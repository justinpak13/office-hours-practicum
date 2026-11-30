import { RefreshRosterResponse, Role } from '@koh/common';
import { ConsoleLogger, Injectable } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource, EntityManager, In, IsNull, Not } from 'typeorm';
import { CourseModel } from '../course/course.entity';
import { CourseSectionMappingModel } from '../login/course-section-mapping.entity';
import { LoginCourseService } from '../login/login-course.service';
import { ProfSectionGroupsModel } from '../login/prof-section-groups.entity';
import { UserCourseModel } from '../profile/user-course.entity';
import { QuestionGroupModel } from '../question/question-group.entity';
import { UserModel } from '../profile/user.entity';
import { RELEASE_LOCK, RedisService } from '../redis/redis.module';
import { KhouryAdminClient } from './khoury-admin.client';
import { KhouryAdminError, RosterResponse } from './khoury-admin.types';

export function normalizeEmail(email: string): string {
  return email
    .trim()
    .toLowerCase()
    .replace(/@husky\.neu\.edu$/, '@northeastern.edu');
}

export function khouryRoleToRole(r: 'Professor' | 'TA' | 'Student'): Role {
  return { Professor: Role.PROFESSOR, TA: Role.TA, Student: Role.STUDENT }[r];
}

const RANK = { [Role.STUDENT]: 0, [Role.TA]: 1, [Role.PROFESSOR]: 2 };
export function higherRole(a: Role, b: Role): Role {
  return RANK[b] > RANK[a] ? b : a;
}

// NOTE: not util.inspect: a QueryFailedError carries the query, parameters and driver detail (user emails). Prints only messages and stacks, following `cause` and `errors`.
export function describeError(e: unknown, depth = 0): string {
  let text: string;
  try {
    text =
      e instanceof Error && e.stack
        ? e.stack
        : String((e as any)?.message ?? String(e));
  } catch {
    text = 'unknown error';
  }
  if (depth >= 4 || e === null || typeof e !== 'object') return text;
  const kids = [
    ...('cause' in e ? [(e as any).cause] : []),
    ...(Array.isArray((e as any).errors) ? (e as any).errors : []),
  ];
  return [text, ...kids.map((k) => describeError(k, depth + 1))].join('\n  ');
}

// NOTE: per (user, course) transaction lock. Every writer that may create a membership (sign-in sync, roster sync, addOverride)
// takes it before reading the row, so two writers can't both insert one (there's no unique index on userId, courseId).
export function lockMembership(
  m: EntityManager,
  userId: number,
  courseId: number,
): Promise<unknown> {
  return m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
    `koh:uc:${userId}:${courseId}`,
  ]);
}

const NOT_LINKED = "Course isn't linked to Khoury Admin yet";
const RELINKED = 'Course was re-linked, try again';

// Minimum gap between syncs for one user (a constant on purpose, not config)
const SYNC_HOURS = 24;
// NOTE: after a failed sync the user is due again this many minutes later instead of after SYNC_HOURS
const RETRY_MINUTES = 15;

@Injectable()
export class KhouryAdminSyncService {
  private readonly logger = new ConsoleLogger(KhouryAdminSyncService.name);

  constructor(
    private client: KhouryAdminClient,
    private config: ConfigService,
    private loginCourse: LoginCourseService,
    private dataSource: DataSource,
    private redisService: RedisService,
  ) {}

  // Runs the sync for a user at most once per 24h. The conditional UPDATE both checks the gate and claims the run, so concurrent requests can't both sync.
  // NOTE: a failed sync (onSignIn returned false or threw) moves the stamp back so the user is due again RETRY_MINUTES later
  // NOTE: a user whose first sync ran without a NUID gets B on the next due sync (up to 24h later), and a stale save() of a user loaded before the claim can null the stamp and cause one extra (idempotent) sync; both accepted
  // NOTE: the in-memory check uses the app clock and the claim uses the DB clock; small drift only delays a sync or adds a no-op query, accepted
  async syncIfDue(user: UserModel): Promise<void> {
    // Cheap in-memory check; the UPDATE below stays the race-safe claim
    if (
      user.lastKhourySyncAt &&
      Date.now() - user.lastKhourySyncAt.getTime() < SYNC_HOURS * 3600_000
    )
      return;
    const claimed = await UserModel.createQueryBuilder()
      .update()
      // NOTE: truncated to ms so the returned JS Date matches the stored value exactly in releaseClaim
      .set({ lastKhourySyncAt: () => "date_trunc('milliseconds', now())" })
      .where(
        `id = :id AND ("lastKhourySyncAt" IS NULL OR "lastKhourySyncAt" < now() - interval '${SYNC_HOURS} hours')`,
        { id: user.id },
      )
      .returning('"lastKhourySyncAt"')
      .execute();
    if (claimed.affected !== 1) return;
    const stamp: Date = claimed.raw[0].lastKhourySyncAt;
    user.lastKhourySyncAt = stamp;
    let ok = false;
    try {
      ok = await this.onSignIn(user);
    } finally {
      if (!ok) await this.releaseClaim(user, stamp);
    }
  }

  // NOTE: moves our claim back so the user is due again in RETRY_MINUTES. Only if the stamp is still ours, so a newer sync is never overwritten. A DB error here is caught and logged, so the sync's own error (if any) is still what reaches the hook.
  private async releaseClaim(user: UserModel, stamp: Date): Promise<void> {
    const retryAt = new Date(
      stamp.getTime() - SYNC_HOURS * 3600_000 + RETRY_MINUTES * 60_000,
    );
    try {
      const res = await UserModel.createQueryBuilder()
        .update()
        .set({ lastKhourySyncAt: retryAt })
        .where('id = :id AND "lastKhourySyncAt" = :stamp', {
          id: user.id,
          stamp,
        })
        .execute();
      if (res.affected === 1) user.lastKhourySyncAt = retryAt;
    } catch (e) {
      this.logger.error(
        `Khoury Admin sync claim release failed: ${describeError(e)}`,
      );
    }
  }

  // NOTE: returns true when every fetch that ran and every save succeeded (a skipped A or B is not a failure); false when a KhouryAdminError was swallowed or KHOURY_SEMESTER is unparseable; throws on any other error
  async onSignIn(user: UserModel): Promise<boolean> {
    // NOTE: a null or blank email skips both A and B (both URLs contain the email) instead of throwing
    const norm = user.email?.trim() ? normalizeEmail(user.email) : null;
    // NOTE: single semester from env; must be bumped each term and profs can't see next term early; compute from date when going live
    const semester = this.config.get('KHOURY_SEMESTER');
    // NOTE: an unparseable semester fails the whole sync like an outage (logged, nothing written, retried), so an empty
    // answer for a term we can't map never overwrites stored section groups
    try {
      this.loginCourse.parseKhourySemester(semester);
    } catch (e) {
      this.logger.error(`Khoury Admin sync skipped: ${e.message}`);
      return false;
    }
    const nuid = user.nuid?.trim();

    // NOTE: allSettled so both requests run together without an unhandled rejection
    const [a, b] = await Promise.allSettled([
      norm
        ? this.client.getSectionGroups(norm, semester)
        : Promise.resolve(null),
      // NOTE: B needs the NUID; without one only A runs (and without an email, neither runs)
      nuid && norm
        ? this.client.getCourses(norm, semester, nuid)
        : Promise.resolve(null),
    ]);
    // NOTE: A and B are independent; an unexpected error (not KhouryAdminError) in one is kept, B still runs, and at the end one error is rethrown (an Error carrying both in `errors` if both failed). Each is tagged with its source (A or B) and keeps the original as `cause`. The JwtStrategy hook logs the failed sync once, (messages and stacks only); a KhouryAdminError is an expected outage and only warns here
    const bugs: unknown[] = [];
    let failed = false;
    try {
      if (a.status === 'rejected') throw a.reason;
      if (a.value === null) {
        this.logger.warn(
          `Skipping Khoury Admin A: user ${user.id} has no email`,
        );
      } else {
        await this.saveSectionGroups(user, a.value.section_groups, semester);
      }
    } catch (e) {
      failed = true;
      if (this.logFailure('A', e))
        bugs.push(
          Object.assign(new Error('Khoury Admin A failed'), { cause: e }),
        );
    }
    try {
      if (b.status === 'rejected') throw b.reason;
      if (b.value === null) {
        this.logger.warn(
          `Skipping Khoury Admin B: user ${user.id} has no ${
            norm ? 'NUID' : 'email'
          }`,
        );
      } else {
        // NOTE: duplicate entries for one group collapse to the highest role
        const best = new Map<string, Role>();
        for (const c of b.value.courses) {
          const r = khouryRoleToRole(c.role);
          const prev = best.get(c.section_group_id);
          best.set(c.section_group_id, prev ? higherRole(prev, r) : r);
        }
        for (const [groupId, role] of best) {
          const course = await CourseModel.findOne({
            where: { khourySectionGroupId: groupId },
          });
          if (course?.enabled) {
            await this.upsertMembership(user.id, course.id, role);
          }
        }
      }
    } catch (e) {
      failed = true;
      if (this.logFailure('B', e))
        bugs.push(
          Object.assign(new Error('Khoury Admin B failed'), { cause: e }),
        );
    }
    if (bugs.length === 1) throw bugs[0];
    if (bugs.length > 1)
      // NOTE: a plain Error with an `errors` list (AggregateError is missing from the es2017 lib typings); the hook logs it (messages and stacks only)
      throw Object.assign(new Error('Khoury Admin A and B failed'), {
        errors: bugs,
      });
    return !failed;
  }

  private async saveSectionGroups(
    user: UserModel,
    groups: { id: string; name: string; crns: number[] }[],
    semester: string,
  ) {
    if (
      groups.length === 0 &&
      !(await ProfSectionGroupsModel.findOneBy({ profId: user.id }))
    )
      return;
    const sectionGroups = groups.map((g) => ({ ...g, semester }));
    // NOTE: profId is unique (one-to-one), so concurrent first sign-ins converge on one row
    await ProfSectionGroupsModel.upsert({ profId: user.id, sectionGroups }, [
      'profId',
    ]);

    const cOld = new Map<string, 'gone' | 'kept' | 'error'>(); // C result per old id: one call and one warn per sign-in
    const currentIds = groups.map((x) => x.id);
    const movable = (g: { id: string }, old: string | null) =>
      !!old?.startsWith('sg_2') && g.id.startsWith('sg_1');
    const loadCourses = async (crns: number[]) => {
      const courses: CourseModel[] = [];
      for (const crn of crns) {
        const c = await this.loginCourse.courseCRNToCourse(crn, semester);
        if (c) courses.push(c);
      }
      return courses;
    };
    // NOTE: C lookups for every group's distinct old ids run together in one pass (each can take the client's 5 s timeout),
    // so the save waits for the slowest call, not the sum. Groups that are already linked or held by A skip C. The loop below
    // re-reads the courses, so its bound UPDATE still compares against the id it just read.
    // NOTE: getRoster errors are always KhouryAdminError (the client wraps everything), so any other throw is a bug. It
    // rejects this Promise.all before any group is linked, so the sign-in sync rejects with only the sections row written.
    const toCheck = new Set<string>();
    for (const g of groups) {
      if (!g.id.startsWith('sg_1')) continue; // only sg_1 groups take moved courses
      const courses = await loadCourses(g.crns);
      if (courses.some((c) => c.khourySectionGroupId === g.id)) continue;
      const olds = courses
        .map((c) => c.khourySectionGroupId)
        .filter((old) => movable(g, old));
      if (olds.some((old) => currentIds.includes(old))) continue;
      for (const old of olds) toCheck.add(old);
    }
    await Promise.all([...toCheck].map((id) => this.oldGroupState(id, cOld)));
    for (const g of groups) {
      const courses = await loadCourses(g.crns);
      if (courses.some((c) => c.khourySectionGroupId === g.id)) continue;
      // NOTE: conditional update; the unique index turns "another course holds this id" (or a race) into a 23505 we skip.
      // Alex's move rule: a course group's (sg_2) sections can move into a set-up group (sg_1), and the old id 404s once empty.
      // So sg_2 -> sg_1 re-links only once the old id is gone: first absent from this A response (cheap filter), then
      // confirmed by C returning 404 (empty everywhere). A alone isn't enough: a co-taught course's other sections may
      // still sit in the sg_2 group for another professor. A partial move waits until the last section moves.
      // Nothing else moves a linked course. Eligibility is decided in JS from the id read; the update only
      // applies if the id is still that value, so a concurrent link can't slip a course past the C check.
      // Re-link clears the stamp (it came from another group); the first link (null id) keeps it.
      // Only one course can hold an id, so if one sg_1 group's CRNs map to two sg_2-linked courses, only the first is re-linked.
      // A held course (C returned a roster, or failed) blocks the whole group, whatever the CRN order, so its sg_1 id stays
      // free for it and no sibling takes it. It blocks every sg_1 group with one of its CRNs until its old group empties;
      // that resolves on the next sign-in after the move completes.
      // A still listing the old id is a partial move: held without calling C. An old id first seen after the pre-pass
      // read has no C result, so it counts as held.
      const held = courses.some((c) => {
        const old = c.khourySectionGroupId;
        return (
          movable(g, old) &&
          (currentIds.includes(old) || cOld.get(old) !== 'gone')
        );
      });
      if (held) continue;
      // NOTE: a moving course goes before never-linked ones, so a null sibling can't take the id and strand it on its dead sg_2 id
      const ordered = [
        ...courses.filter((c) => c.khourySectionGroupId !== null),
        ...courses.filter((c) => c.khourySectionGroupId === null),
      ];
      for (const course of ordered) {
        const old = course.khourySectionGroupId;
        const eligible =
          old === null || (movable(g, old) && !currentIds.includes(old));
        if (!eligible) continue; // belongs to another group, try the next CRN
        try {
          const res = await CourseModel.createQueryBuilder()
            .update()
            .set({
              khourySectionGroupId: g.id,
              khouryRosterGeneratedAt: () =>
                'CASE WHEN "khourySectionGroupId" IS NULL THEN "khouryRosterGeneratedAt" ELSE NULL END',
            })
            .where(
              'id = :id AND "khourySectionGroupId" IS NOT DISTINCT FROM CAST(:old AS text)',
              { id: course.id, old },
            )
            .execute();
          // Success or a lost race both stop the group, so no sibling takes the id; a lost race resolves on the next sign-in.
          // A concurrent sign-in that linked this same course to g.id (co-teaching) is not a loss.
          if (
            res.affected !== 1 &&
            (await CourseModel.findOneBy({ id: course.id }))
              ?.khourySectionGroupId !== g.id
          )
            this.logger.warn(
              `Course ${course.id}: group id changed during sign-in, ${g.id} not linked`,
            );
          break;
        } catch (e) {
          if (e?.driverError?.code !== '23505') throw e;
          this.logger.warn(
            `Course ${course.id}: ${g.id} already held by another course, link skipped`,
          );
          break;
        }
      }
    }
  }

  private async oldGroupState(
    id: string,
    cache: Map<string, 'gone' | 'kept' | 'error'>,
  ) {
    try {
      cache.set(id, (await this.client.getRoster(id)) ? 'kept' : 'gone');
    } catch (e) {
      if (!(e instanceof KhouryAdminError)) throw e;
      this.logger.warn(
        `Khoury Admin C ${id} failed, not re-linking: ${e.message}`,
      );
      cache.set(id, 'error');
    }
  }

  private upsertMembership(userId: number, courseId: number, role: Role) {
    // NOTE: the advisory lock only serializes membership upserts per user and course; the sync itself is claimed by the conditional UPDATE in syncIfDue
    return this.dataSource.transaction(async (m) => {
      await lockMembership(m, userId, courseId);
      const uc = await m.findOneBy(UserCourseModel, { userId, courseId });
      if (!uc) {
        await m.save(m.create(UserCourseModel, { userId, courseId, role }));
        return;
      }
      // NOTE: self-enroll placeholder (override+expires) upgrades and becomes permanent; manual pin (override only) keeps its role, same role clears the flag; normal row upgrades and loses expires
      let changed = false;
      if (uc.override && !uc.expires) {
        if (uc.role === role) {
          uc.override = false;
          changed = true;
        }
      } else {
        const up = higherRole(uc.role, role);
        if (up !== uc.role) {
          uc.role = up;
          changed = true;
        }
        if (uc.override || uc.expires) {
          uc.override = false;
          uc.expires = false;
          changed = true;
        }
      }
      if (changed) await m.save(uc);
    });
  }

  // NOTE: applies endpoint C to one course in one transaction. Only people who already have an account get memberships.
  // NOTE: every read and write inside the transaction goes through `m`; Active Record save()/remove() would bypass it
  async syncRoster(course: CourseModel): Promise<RefreshRosterResponse> {
    const kept = "Couldn't reach Khoury Admin, kept the current roster";
    const id = course.khourySectionGroupId;
    if (!id) return { status: 'failed', message: NOT_LINKED };
    let roster: RosterResponse | null = null;
    try {
      roster = await this.client.getRoster(id);
    } catch (e) {
      if (this.logFailure(`C ${id}`, e)) throw e;
    }
    // NOTE: a 404 (null) is a failure too, never an empty roster
    if (!roster) return { status: 'failed', message: kept };
    const gen = new Date(roster.generated_at);

    // NOTE: highest role per roster person, keyed by NUID, with every non-empty email they're listed under (for the legacy fallback)
    const people = new Map<string, { emails: Set<string>; role: Role }>();
    const add = (p: { email: string; nuid: string }, role: Role) => {
      const prev = people.get(p.nuid);
      const emails = prev?.emails ?? new Set<string>();
      const email = normalizeEmail(p.email);
      if (email) emails.add(email);
      people.set(p.nuid, {
        emails,
        role: prev ? higherRole(prev.role, role) : role,
      });
    };
    roster.professors.forEach((p) => add(p, Role.PROFESSOR));
    roster.tas.forEach((p) => add(p, Role.TA));
    roster.sections.forEach((s) =>
      s.students.forEach((p) => add(p, Role.STUDENT)),
    );

    return this.dataSource.transaction(
      async (m): Promise<RefreshRosterResponse> => {
        // NOTE: lock order is course row -> user_course rows -> advisory locks.
        // The course is re-read under a row lock so concurrent syncs of one course run one after another and the late-arrival check sees the latest stamp.
        // NO KEY UPDATE, not UPDATE, so a sign-in inserting a membership (FK share lock on the course) isn't blocked by it.
        const locked = await m.findOne(CourseModel, {
          where: { id: course.id },
          lock: { mode: 'for_no_key_update' },
        });
        // NOTE: deleted, or re-linked to another group since the fetch (T19): this roster is for the old group
        if (locked?.khourySectionGroupId !== id)
          return { status: 'failed', message: RELINKED };
        // NOTE: checked on the locked row, not the caller's possibly stale copy
        if (!locked.enabled)
          return { status: 'failed', message: 'Course is disabled' };
        const prev = locked.khouryRosterGeneratedAt;
        // NOTE: an older response that arrived after a newer one; generated_at never decides whether data changed
        if (prev && gen.getTime() <= prev.getTime())
          return { status: 'unchanged', message: 'No changes' };

        // NOTE: each person matches the users with their NUID, else one legacy row (no keycloakSub) with one of their emails. Never by email for a Keycloak user.
        const desired = new Map<number, Role>();
        const want = (userId: number, role: Role) =>
          desired.set(userId, higherRole(desired.get(userId) ?? role, role));
        const byNuid = people.size
          ? await m.find(UserModel, { where: { nuid: In([...people.keys()]) } })
          : [];
        const left = [...people].filter(
          ([nuid]) => !byNuid.some((u) => u.nuid === nuid),
        );
        for (const u of byNuid) want(u.id, people.get(u.nuid).role);
        const emails = left.flatMap(([, p]) => [...p.emails]);
        const legacy = emails.length
          ? await m
              .createQueryBuilder(UserModel, 'u')
              .where(
                `u."keycloakSub" IS NULL AND regexp_replace(LOWER(BTRIM(u.email)), '@husky\\.neu\\.edu$', '@northeastern.edu') IN (:...emails)`,
                { emails },
              )
              .getMany()
          : [];
        // NOTE: rows of an ambiguous person are never removed; we can't tell which one is theirs
        const ambiguous = new Set<number>();
        for (const [, p] of left) {
          const hits = legacy.filter((u) =>
            p.emails.has(normalizeEmail(u.email)),
          );
          if (hits.length > 1) {
            hits.forEach((u) => ambiguous.add(u.id));
            this.logger.warn(
              `Course ${course.id}: a roster person matches more than one legacy row by email, skipped`,
            );
          } else if (hits.length === 1) want(hits[0].id, p.role);
        }

        // NOTE: row-locked so a concurrent manual pin (addOverride) can't be overwritten or deleted
        const current = await m.find(UserCourseModel, {
          where: { courseId: course.id },
          lock: { mode: 'pessimistic_write' },
        });
        const eligible = current.filter(
          (uc) => !uc.override && uc.role !== Role.PROFESSOR,
        );
        const dropped = eligible.filter(
          (uc) => !desired.has(uc.userId) && !ambiguous.has(uc.userId),
        );
        // NOTE: a question group's creatorId references the membership (no cascade), so deleting it would fail the whole sync.
        // Such rows are left for a later sync; nothing is nulled.
        // They're filtered before the brake and left out of both sides of it, so they don't inflate it on every later sync.
        const held = dropped.length
          ? await m.find(QuestionGroupModel, {
              where: { creatorId: In(dropped.map((uc) => uc.id)) },
            })
          : [];
        const toRemove = dropped.filter((uc) => {
          if (!held.some((g) => g.creatorId === uc.id)) return true;
          this.logger.warn(
            `Course ${course.id}: membership ${uc.id} is referenced by a question group, not removed`,
          );
          return false;
        });
        // NOTE: a legacy row whose email belongs to a Keycloak user matched by NUID in this run is a migrated duplicate.
        // It is still removed, but left out of both sides of the brake, so the brake measures only real drops.
        const kcEmails = new Set(
          byNuid
            .filter((u) => u.keycloakSub && u.email)
            .map((u) => normalizeEmail(u.email)),
        );
        const removedUsers = toRemove.length
          ? await m.find(UserModel, {
              where: { id: In(toRemove.map((uc) => uc.userId)) },
            })
          : [];
        const migrated = removedUsers.filter(
          (u) =>
            !u.keycloakSub && u.email && kcEmails.has(normalizeEmail(u.email)),
        ).length;
        const pool =
          eligible.length - (dropped.length - toRemove.length) - migrated;
        if (pool > 0 && (toRemove.length - migrated) / pool > 0.5)
          return {
            status: 'skipped',
            message:
              'Too many people would be removed, kept the current roster',
          };

        let changed = 0;
        // NOTE: the same per-user advisory lock as upsertMembership, so a concurrent sign-in can't add a second row for a new member.
        // Taken in id order; a member created by a sign-in between our read and the lock is left as the sign-in made it.
        const missing = [...desired.keys()]
          .filter((u) => !current.some((uc) => uc.userId === u))
          .sort((a, b) => a - b);
        for (const u of missing) await lockMembership(m, u, course.id);
        const raced = missing.length
          ? await m.find(UserCourseModel, {
              where: { courseId: course.id, userId: In(missing) },
            })
          : [];
        for (const [userId, role] of desired) {
          const uc = current.find((r) => r.userId === userId);
          if (!uc) {
            if (raced.some((r) => r.userId === userId)) continue;
            await m.save(
              m.create(UserCourseModel, { userId, courseId: course.id, role }),
            );
            changed++;
            continue;
          }
          const before = [uc.role, uc.override, !!uc.expires].join();
          if (uc.override && !uc.expires) {
            // NOTE: manual pin: role untouched, the flag clears only when the roster agrees
            if (uc.role === role) uc.override = false;
          } else {
            // NOTE: like upsertMembership, a self-enroll placeholder (override + expires) takes the roster role and becomes permanent; professors are never downgraded
            if (uc.role !== Role.PROFESSOR) uc.role = role;
            uc.override = false;
            uc.expires = false;
          }
          if ([uc.role, uc.override, !!uc.expires].join() === before) continue;
          await m.save(uc);
          changed++;
        }

        if (toRemove.length) {
          await m.remove(toRemove);
          changed += toRemove.length;
        }

        // NOTE: CRNs are add-only; getPendingCourses finds a registered course by its first CRN
        const crns = [...new Set(roster.sections.map((s) => s.crn))];
        const have = new Set(
          (
            await m.find(CourseSectionMappingModel, {
              where: { courseId: course.id },
            })
          ).map((x) => x.crn),
        );
        // NOTE: like editCourse's crnAlreadyRegistered check, a CRN another course of the same semester holds is skipped
        const taken = crns.length
          ? (
              await m
                .createQueryBuilder(CourseSectionMappingModel, 'csm')
                .innerJoin('csm.course', 'c')
                .where('csm.crn IN (:...crns) AND csm."courseId" != :id', {
                  crns,
                  id: course.id,
                })
                .andWhere('c."semesterId" IS NOT DISTINCT FROM :sem', {
                  sem: locked.semesterId,
                })
                .getMany()
            ).map((x) => x.crn)
          : [];
        for (const crn of crns) {
          if (have.has(crn)) continue;
          if (taken.includes(crn)) {
            this.logger.warn(
              `Course ${course.id}: CRN ${crn} is already registered to another course this semester, not added`,
            );
            continue;
          }
          await m.save(
            m.create(CourseSectionMappingModel, { crn, courseId: course.id }),
          );
          changed++;
        }
        // NOTE: saving the stamp doesn't count as a change
        await m.update(CourseModel, course.id, {
          khouryRosterGeneratedAt: gen,
        });
        return changed
          ? { status: 'updated', message: 'Roster updated' }
          : { status: 'unchanged', message: 'No changes' };
      },
    );
  }

  // A failed call keeps what OH already has. A KhouryAdminError only warns; returns true for any other error, which the caller keeps and rethrows (the hook logs it)
  private logFailure(which: string, e: unknown): boolean {
    if (!(e instanceof KhouryAdminError)) return true;
    this.logger.warn(`Khoury Admin ${which} failed: ${e.message}`);
    return false;
  }

  // "Refresh roster" (T16): at most one roster sync per course per 60 s, across all server instances (the stamp is a Redis key).
  // NOTE: an unlinked course fails without a stamp; a throw or a re-link result clears it so the user can retry at once; every other result keeps it, so a Khoury Admin outage stays rate limited
  async refreshRoster(courseId: number): Promise<RefreshRosterResponse> {
    const course = await CourseModel.findOneBy({ id: courseId });
    if (!course?.khourySectionGroupId)
      return { status: 'failed', message: NOT_LINKED };
    const db = this.redisService.getClient('db');
    const key = `koh:refresh:${courseId}`;
    const token = randomBytes(16).toString('hex');
    try {
      if ((await db.set(key, token, 'PX', 60_000, 'NX')) !== 'OK')
        return {
          status: 'skipped',
          message: 'Roster was refreshed less than a minute ago',
        };
    } catch (e) {
      // NOTE: fail open: Redis being down must not block a refresh; the course row lock in syncRoster still serializes syncs
      this.logger.error(`Refresh rate limit unavailable: ${describeError(e)}`);
    }
    // NOTE: compare-and-delete: a sync that ran past 60 s must not delete the stamp a later request set. A failed delete is ignored; the stamp then just expires after 60 s
    const clear = () =>
      db.eval(RELEASE_LOCK, 1, key, token).catch(() => undefined);
    let result: RefreshRosterResponse;
    try {
      result = await this.syncRoster(course);
    } catch (e) {
      await clear();
      throw e;
    }
    if (result.message === RELINKED) await clear();
    return result;
  }

  // Tests: deletes every refresh stamp (only keys under koh:refresh:, never a flush of the shared Redis)
  async resetRateLimit(): Promise<void> {
    const db = this.redisService.getClient('db');
    const keys: string[] = [];
    let cursor = '0';
    do {
      const [next, batch] = await db.scan(cursor, 'MATCH', 'koh:refresh:*');
      keys.push(...batch);
      cursor = next;
    } while (cursor !== '0');
    if (keys.length) await db.del(...keys);
  }

  // NOTE: daily always; add/drop-daily vs weekly switch later
  // NOTE: sequential on purpose; one course's throw or failed/skipped result is logged and the loop goes on
  // NOTE: the Redis lock makes pm2 cluster instances run this once; the 30 min TTL is far longer than one run, and a crashed holder frees it by expiry
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async syncAllRosters(): Promise<void> {
    try {
      await this.redisService.withLock(
        'locks:syncAllRosters',
        30 * 60_000,
        async () => {
          const ids = (
            await CourseModel.find({
              select: { id: true },
              where: { enabled: true, khourySectionGroupId: Not(IsNull()) },
              order: { id: 'ASC' },
            })
          ).map((c) => c.id);
          for (const id of ids) {
            try {
              // NOTE: reloaded so a course re-linked or disabled mid-run uses its current state
              const course = await CourseModel.findOneBy({
                id,
                enabled: true,
                khourySectionGroupId: Not(IsNull()),
              });
              if (!course) continue;
              const r = await this.syncRoster(course);
              if (r.status !== 'updated' && r.status !== 'unchanged')
                this.logger.warn(
                  `Roster sync for course ${id}: ${r.status}, ${r.message}`,
                );
            } catch (e) {
              // NOTE: describeError, never the raw error: a QueryFailedError carries query parameters (emails, NUIDs)
              this.logger.error(
                `Roster sync for course ${id} threw: ${describeError(e)}`,
              );
            }
          }
        },
      );
    } catch (e) {
      this.logger.error(`Roster sync job failed: ${describeError(e)}`);
    }
  }
}
