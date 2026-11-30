import { Role } from '@koh/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource, EntityManager } from 'typeorm';
import { CourseModel } from '../course/course.entity';
import { LoginCourseService } from '../login/login-course.service';
import { CourseSectionMappingModel } from '../login/course-section-mapping.entity';
import { ProfSectionGroupsModel } from '../login/prof-section-groups.entity';
import { UserCourseModel } from '../profile/user-course.entity';
import { UserModel } from '../profile/user.entity';
import {
  CourseFactory,
  ProfSectionGroupsFactory,
  QuestionGroupFactory,
  QueueFactory,
  SemesterFactory,
  UserCourseFactory,
  UserFactory,
} from '../../test/util/factories';
import { TestConfigModule, TestTypeOrmModule } from '../../test/util/testUtils';
import {
  higherRole,
  KhouryAdminSyncService,
  khouryRoleToRole,
  normalizeEmail,
} from './khoury-admin-sync.service';
import { RedisService } from '../redis/redis.module';
import { KhouryAdminClient } from './khoury-admin.client';
import { KhouryAdminError } from './khoury-admin.types';

describe('KhouryAdminSyncService', () => {
  let service: KhouryAdminSyncService;
  let conn: DataSource;
  const redis = { withLock: jest.fn() };
  const client = {
    getSectionGroups: jest.fn(),
    getCourses: jest.fn(),
    getRoster: jest.fn(),
  };
  const NUID = '001234567';
  const sem = '202710'; // Fall 2026, matches KHOURY_SEMESTER in .env.test

  beforeAll(async () => {
    const module: TestingModule = await Test.createTestingModule({
      imports: [TestTypeOrmModule, TestConfigModule],
      providers: [
        KhouryAdminSyncService,
        LoginCourseService,
        ConfigService,
        { provide: KhouryAdminClient, useValue: client },
        { provide: RedisService, useValue: redis },
      ],
    }).compile();
    service = module.get(KhouryAdminSyncService);
    conn = module.get(DataSource);
  });
  afterAll(() => conn.destroy());
  let error: jest.SpyInstance;
  let warn: jest.SpyInstance;
  afterEach(() => jest.restoreAllMocks());
  beforeEach(async () => {
    error = jest
      .spyOn((service as any).logger, 'error')
      .mockImplementation(() => undefined);
    warn = jest
      .spyOn((service as any).logger, 'warn')
      .mockImplementation(() => undefined);
    await conn.synchronize(true);
    redis.withLock
      .mockReset()
      .mockImplementation((_k, _t, work) => work().then(() => true));
    client.getSectionGroups.mockReset().mockResolvedValue({
      semester: sem,
      section_groups: [],
    });
    client.getRoster.mockReset().mockResolvedValue(null);
    client.getCourses.mockReset().mockResolvedValue({
      semester: sem,
      courses: [],
    });
  });

  // sign in a legacy user by email, creating the row first when missing
  const signIn = async (email: string) => {
    const e = normalizeEmail(email);
    const user =
      (await UserModel.findOneBy({ email: e })) ??
      (await UserFactory.create({ nuid: NUID, email: e }));
    await service.onSignIn(user);
    return user;
  };

  const fall2026 = () => SemesterFactory.create({ season: 'Fall', year: 2026 });

  // Seam: a concurrent sign-in changes the course's id right after the save's second read of it (the one the UPDATE is bound to);
  // the first read is the C pre-pass.
  const changeAfterSecondRead = (courseId: number, to: string, nth = 2) => {
    const loginCourse = (service as any).loginCourse;
    const real = loginCourse.courseCRNToCourse.bind(loginCourse);
    let reads = 0;
    jest
      .spyOn(loginCourse, 'courseCRNToCourse')
      .mockImplementation(async (...args: any[]) => {
        const c = await (real as any)(...args);
        if (c?.id === courseId && ++reads === nth)
          await CourseModel.update(
            { id: courseId },
            { khourySectionGroupId: to },
          );
        return c;
      });
  };

  it('normalizeEmail, roles and higherRole', () => {
    expect(normalizeEmail('Rivera.Jo@Husky.NEU.edu')).toBe(
      'rivera.jo@northeastern.edu',
    );
    expect(khouryRoleToRole('TA')).toBe(Role.TA);
    expect(higherRole(Role.TA, Role.STUDENT)).toBe(Role.TA);
    expect(higherRole(Role.TA, Role.PROFESSOR)).toBe(Role.PROFESSOR);
  });

  it('saves A into ProfSectionGroupsModel; no row for an empty result', async () => {
    const u = await UserFactory.create({
      nuid: NUID,
      email: 'p@northeastern.edu',
    });
    await signIn('p@northeastern.edu');
    expect(await ProfSectionGroupsModel.count()).toBe(0);

    client.getSectionGroups.mockResolvedValue({
      semester: sem,
      section_groups: [{ id: 'sg_1', name: 'CS 1', crns: [11, 12] }],
    });
    await signIn('p@northeastern.edu');
    const row = await ProfSectionGroupsModel.findOneBy({ profId: u.id });
    expect(row.sectionGroups).toEqual([
      { id: 'sg_1', name: 'CS 1', crns: [11, 12], semester: sem },
    ]);
    await signIn('p@northeastern.edu');
    expect(await ProfSectionGroupsModel.count()).toBe(1);
  });

  describe('CRN linking', () => {
    const groups = (id: string) => ({
      semester: sem,
      section_groups: [{ id, name: 'CS 1', crns: [11, 12] }],
    });
    const mapped = async (extra = {}) => {
      const course = await CourseFactory.create({
        semester: await fall2026(),
        ...extra,
      });
      await CourseSectionMappingModel.create({
        crn: 12,
        courseId: course.id,
      }).save();
      return course;
    };

    it('links a course with null id by CRN', async () => {
      const course = await mapped();
      client.getSectionGroups.mockResolvedValue(groups('sg_1'));
      await signIn('p@northeastern.edu');
      expect(
        (await CourseModel.findOneBy({ id: course.id })).khourySectionGroupId,
      ).toBe('sg_1');
    });

    it('skips when another course already holds the id', async () => {
      await CourseFactory.create({ khourySectionGroupId: 'sg_1' });
      const course = await mapped();
      client.getSectionGroups.mockResolvedValue(groups('sg_1'));
      await signIn('p@northeastern.edu');
      expect(
        (await CourseModel.findOneBy({ id: course.id })).khourySectionGroupId,
      ).toBeNull();
    });

    describe('moved-group re-link', () => {
      const sg1 = 'sg_100000000000000001';
      const sg1b = 'sg_100000000000000002';
      const sg2 = 'sg_200000000000000001';
      const stamp = new Date('2026-01-01T00:00:00Z');
      const run = async (from: string | null, to: string) => {
        const course = await mapped({
          khourySectionGroupId: from,
          khouryRosterGeneratedAt: stamp,
        });
        client.getSectionGroups.mockResolvedValue(groups(to));
        await signIn('p@northeastern.edu');
        return CourseModel.findOneBy({ id: course.id });
      };

      it('an old id that appears after the pre-pass read has no C result: group stays held', async () => {
        const course = await mapped({ khouryRosterGeneratedAt: stamp });
        client.getSectionGroups.mockResolvedValue(groups(sg1));
        changeAfterSecondRead(course.id, sg2, 1); // between the pre-pass and the save's read
        await signIn('p@northeastern.edu');
        expect(client.getRoster).not.toHaveBeenCalled();
        const c = await CourseModel.findOneBy({ id: course.id });
        expect(c.khourySectionGroupId).toBe(sg2);
        expect(c.khouryRosterGeneratedAt).toEqual(stamp);
      });

      it('sg_2 -> sg_1 re-links and clears the stamp', async () => {
        const c = await run(sg2, sg1);
        expect(c.khourySectionGroupId).toBe(sg1);
        expect(c.khouryRosterGeneratedAt).toBeNull();
      });

      it('does not re-link when the id changed to sg_2 after the read', async () => {
        const course = await mapped({ khouryRosterGeneratedAt: stamp });
        client.getSectionGroups.mockResolvedValue(groups(sg1));
        // Seam: a concurrent sign-in links the course to sg_2 right after the save reads it (null id).
        changeAfterSecondRead(course.id, sg2);
        await signIn('p@northeastern.edu');
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining(`Course ${course.id}: group id changed`),
        );
        const c = await CourseModel.findOneBy({ id: course.id });
        expect(c.khourySectionGroupId).toBe(sg2);
        expect(c.khouryRosterGeneratedAt).toEqual(stamp);
        expect(client.getRoster).not.toHaveBeenCalled();
      });

      it('race: a sibling CRN does not take the sg_1 id when the first course moved to sg_2', async () => {
        const b = await mapped({ khouryRosterGeneratedAt: stamp });
        const a = await CourseFactory.create({
          semester: b.semester,
          khouryRosterGeneratedAt: stamp,
        });
        await CourseSectionMappingModel.create({
          crn: 11,
          courseId: a.id,
        }).save();
        client.getSectionGroups.mockResolvedValue(groups(sg1));
        changeAfterSecondRead(a.id, sg2);
        await signIn('p@northeastern.edu');
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining(`Course ${a.id}: group id changed`),
        );
        const ca = await CourseModel.findOneBy({ id: a.id });
        const cb = await CourseModel.findOneBy({ id: b.id });
        expect(ca.khourySectionGroupId).toBe(sg2);
        expect(ca.khouryRosterGeneratedAt).toEqual(stamp);
        expect(cb.khourySectionGroupId).toBeNull();
        expect(cb.khouryRosterGeneratedAt).toEqual(stamp);
      });

      it('race: an sg_2 course (old id gone) whose id changes before the update is not re-linked', async () => {
        const course = await mapped({
          khourySectionGroupId: sg2,
          khouryRosterGeneratedAt: stamp,
        });
        client.getSectionGroups.mockResolvedValue(groups(sg1));
        changeAfterSecondRead(course.id, sg1b);
        await signIn('p@northeastern.edu');
        expect(client.getRoster).toHaveBeenCalledWith(sg2);
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining(`Course ${course.id}: group id changed`),
        );
        const c = await CourseModel.findOneBy({ id: course.id });
        expect(c.khourySectionGroupId).toBe(sg1b);
        expect(c.khouryRosterGeneratedAt).toEqual(stamp);
      });

      it('sg_1 -> other sg_1 is unchanged', async () => {
        const c = await run(sg1, sg1b);
        expect(c.khourySectionGroupId).toBe(sg1);
        expect(c.khouryRosterGeneratedAt).toEqual(stamp);
      });

      it('sg_1 -> sg_2 is unchanged', async () => {
        const c = await run(sg1, sg2);
        expect(c.khourySectionGroupId).toBe(sg1);
        expect(c.khouryRosterGeneratedAt).toEqual(stamp);
      });

      it('sg_2 -> other sg_2 is unchanged', async () => {
        const c = await run(sg2, 'sg_200000000000000002');
        expect(c.khourySectionGroupId).toBe(sg2);
        expect(c.khouryRosterGeneratedAt).toEqual(stamp);
      });

      it('partial move: waits while A still lists the old sg_2 id', async () => {
        const course = await mapped({
          khourySectionGroupId: sg2,
          khouryRosterGeneratedAt: stamp,
        });
        await CourseSectionMappingModel.create({
          crn: 11,
          courseId: course.id,
        }).save();
        client.getSectionGroups.mockResolvedValue({
          semester: sem,
          section_groups: [
            { id: sg1, name: 'CS 1', crns: [11] },
            { id: sg2, name: 'CS 1 Boston', crns: [12] },
          ],
        });
        await signIn('p@northeastern.edu');
        expect(client.getRoster).not.toHaveBeenCalled();
        let c = await CourseModel.findOneBy({ id: course.id });
        expect(c.khourySectionGroupId).toBe(sg2);
        expect(c.khouryRosterGeneratedAt).toEqual(stamp);

        client.getSectionGroups.mockResolvedValue({
          semester: sem,
          section_groups: [{ id: sg1, name: 'CS 1', crns: [11, 12] }],
        });
        await signIn('p@northeastern.edu');
        expect(client.getRoster).toHaveBeenCalledWith(sg2);
        c = await CourseModel.findOneBy({ id: course.id });
        expect(c.khourySectionGroupId).toBe(sg1);
        expect(c.khouryRosterGeneratedAt).toBeNull();
      });

      it('partial move blocks a sibling from the sg_1 id, with no C call', async () => {
        const x = await mapped({ khourySectionGroupId: sg2 });
        const y = await CourseFactory.create({ semester: x.semester });
        await CourseSectionMappingModel.create({
          crn: 13,
          courseId: y.id,
        }).save();
        client.getSectionGroups.mockResolvedValue({
          semester: sem,
          section_groups: [
            { id: sg2, name: 'CS 1 Boston', crns: [14] },
            { id: sg1, name: 'CS 1', crns: [12, 13] },
          ],
        });
        await signIn('p@northeastern.edu');
        expect(client.getRoster).not.toHaveBeenCalled();
        expect(
          (await CourseModel.findOneBy({ id: x.id })).khourySectionGroupId,
        ).toBe(sg2);
        expect(
          (await CourseModel.findOneBy({ id: y.id })).khourySectionGroupId,
        ).toBeNull();
      });

      it('C returns a roster (co-taught): unchanged, C asked for the old id', async () => {
        client.getRoster.mockResolvedValue({ id: sg2 });
        const c = await run(sg2, sg1);
        expect(client.getRoster).toHaveBeenCalledWith(sg2);
        expect(c.khourySectionGroupId).toBe(sg2);
        expect(c.khouryRosterGeneratedAt).toEqual(stamp);
      });

      it('C returns null: re-linked, stamp cleared', async () => {
        const c = await run(sg2, sg1);
        expect(client.getRoster).toHaveBeenCalledWith(sg2);
        expect(c.khourySectionGroupId).toBe(sg1);
        expect(c.khouryRosterGeneratedAt).toBeNull();
      });

      it('C throws: unchanged, warns, A is still saved', async () => {
        client.getRoster.mockRejectedValue(new KhouryAdminError('down'));
        const c = await run(sg2, sg1);
        expect(c.khourySectionGroupId).toBe(sg2);
        expect(c.khouryRosterGeneratedAt).toEqual(stamp);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(sg2));
        expect(warn).not.toHaveBeenCalledWith(
          expect.stringContaining('A failed'),
        );
        expect(await ProfSectionGroupsModel.findOneBy({})).toBeTruthy();
      });

      it('C is called once per old id and warns once, across groups', async () => {
        client.getRoster.mockRejectedValue(new KhouryAdminError('down'));
        const course = await mapped({ khourySectionGroupId: sg2 });
        await CourseSectionMappingModel.create({
          crn: 11,
          courseId: course.id,
        }).save();
        await CourseSectionMappingModel.create({
          crn: 13,
          courseId: course.id,
        }).save();
        client.getSectionGroups.mockResolvedValue({
          semester: sem,
          section_groups: [
            { id: sg1, name: 'CS 1', crns: [11, 12] },
            { id: sg1b, name: 'CS 2', crns: [13] },
          ],
        });
        await signIn('p@northeastern.edu');
        expect(client.getRoster).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledTimes(1);
      });

      it.each([
        [[12, 13], 'roster'],
        [[13, 12], 'roster'],
        [[12, 13], 'error'],
        [[13, 12], 'error'],
      ])(
        'a held course does not let a sibling CRN take the sg_1 id (CRNs %j, C %s)',
        async (crns, c) => {
          if (c === 'roster') client.getRoster.mockResolvedValue({ id: sg2 });
          else client.getRoster.mockRejectedValue(new KhouryAdminError('down'));
          const held = await mapped({ khourySectionGroupId: sg2 });
          const sibling = await CourseFactory.create({
            semester: held.semester,
          });
          await CourseSectionMappingModel.create({
            crn: 13,
            courseId: sibling.id,
          }).save();
          client.getSectionGroups.mockResolvedValue({
            semester: sem,
            section_groups: [{ id: sg1, name: 'CS 1', crns }],
          });
          await signIn('p@northeastern.edu');
          expect(
            (await CourseModel.findOneBy({ id: held.id })).khourySectionGroupId,
          ).toBe(sg2);
          expect(
            (await CourseModel.findOneBy({ id: sibling.id }))
              .khourySectionGroupId,
          ).toBeNull();
        },
      );

      // Rosters stay pending until released; open() frees them all (and any later call) so a failed wait can't hang the sign-in.
      const holdRosters = () => {
        const pending: Record<string, (v: any) => void> = {};
        let released = false;
        client.getRoster.mockImplementation(
          (id: string) =>
            new Promise((r) => {
              if (released) r(null);
              else pending[id] = r;
            }),
        );
        return {
          pending,
          open: () => {
            released = true;
            Object.values(pending).forEach((r) => r(null));
          },
        };
      };
      const waitForCalls = async (
        n: number,
        hold: { open: () => void },
        p: Promise<unknown>,
      ) => {
        for (let i = 0; i < 200; i++) {
          if (client.getRoster.mock.calls.length >= n) return;
          await new Promise((r) => setTimeout(r, 10));
        }
        hold.open();
        await p.catch(() => undefined);
        throw new Error(
          `expected ${n} concurrent C calls, got ${client.getRoster.mock.calls.length}`,
        );
      };

      it('checks old ids of different sg_1 groups concurrently', async () => {
        const a = await mapped({ khourySectionGroupId: sg2 });
        const sg2b = 'sg_200000000000000002';
        const b = await CourseFactory.create({
          semester: a.semester,
          khourySectionGroupId: sg2b,
        });
        await CourseSectionMappingModel.create({
          crn: 13,
          courseId: b.id,
        }).save();
        const hold = holdRosters();
        client.getSectionGroups.mockResolvedValue({
          semester: sem,
          section_groups: [
            { id: sg1, name: 'CS 1', crns: [12] },
            { id: sg1b, name: 'CS 2', crns: [13] },
          ],
        });
        const p = signIn('p@northeastern.edu');
        await waitForCalls(2, hold, p);
        hold.pending[sg2](null);
        hold.pending[sg2b](null);
        await p;
        expect(client.getRoster).toHaveBeenCalledTimes(2);
        expect(
          (await CourseModel.findOneBy({ id: a.id })).khourySectionGroupId,
        ).toBe(sg1);
        expect(
          (await CourseModel.findOneBy({ id: b.id })).khourySectionGroupId,
        ).toBe(sg1b);
      });

      it('checks two different old ids concurrently', async () => {
        const a = await mapped({ khourySectionGroupId: sg2 });
        const sg2b = 'sg_200000000000000002';
        const b = await CourseFactory.create({
          semester: a.semester,
          khourySectionGroupId: sg2b,
        });
        await CourseSectionMappingModel.create({
          crn: 13,
          courseId: b.id,
        }).save();
        const hold = holdRosters();
        client.getSectionGroups.mockResolvedValue({
          semester: sem,
          section_groups: [{ id: sg1, name: 'CS 1', crns: [12, 13] }],
        });
        const p = signIn('p@northeastern.edu');
        await waitForCalls(2, hold, p);
        expect(Object.keys(hold.pending).sort()).toEqual([sg2, sg2b]);
        hold.pending[sg2](null);
        hold.pending[sg2b]({ id: sg2b }); // b is co-taught: holds the whole group
        await p;
        expect(client.getRoster).toHaveBeenCalledTimes(2);
        expect(
          (await CourseModel.findOneBy({ id: a.id })).khourySectionGroupId,
        ).toBe(sg2);
        expect(
          (await CourseModel.findOneBy({ id: b.id })).khourySectionGroupId,
        ).toBe(sg2b);
      });

      it.each([[[12, 13]], [[13, 12]]])(
        'a moving course takes the id before a never-linked sibling (CRNs %j)',
        async (crns) => {
          const moving = await mapped({ khourySectionGroupId: sg2 });
          const fresh = await CourseFactory.create({
            semester: moving.semester,
          });
          await CourseSectionMappingModel.create({
            crn: 13,
            courseId: fresh.id,
          }).save();
          client.getSectionGroups.mockResolvedValue({
            semester: sem,
            section_groups: [{ id: sg1, name: 'CS 1', crns }],
          });
          await signIn('p@northeastern.edu');
          expect(
            (await CourseModel.findOneBy({ id: moving.id }))
              .khourySectionGroupId,
          ).toBe(sg1);
          expect(
            (await CourseModel.findOneBy({ id: fresh.id }))
              .khourySectionGroupId,
          ).toBeNull();
        },
      );

      it('no warn when a concurrent sign-in linked the same course to the same id', async () => {
        const course = await mapped();
        client.getSectionGroups.mockResolvedValue(groups(sg1));
        changeAfterSecondRead(course.id, sg1);
        await signIn('p@northeastern.edu');
        expect(warn).not.toHaveBeenCalled();
        expect(
          (await CourseModel.findOneBy({ id: course.id })).khourySectionGroupId,
        ).toBe(sg1);
      });

      it('an unexpected C error rejects the pre-pass: nothing linked, sections row kept, claim released', async () => {
        const course = await mapped({ khourySectionGroupId: sg2 });
        const u = await UserFactory.create({
          nuid: NUID,
          email: 'p@northeastern.edu',
        });
        client.getSectionGroups.mockResolvedValue(groups(sg1));
        client.getRoster.mockRejectedValue(new Error('bug'));
        await expect(service.syncIfDue(u)).rejects.toMatchObject({
          message: 'Khoury Admin A failed',
          cause: { message: 'bug' },
        });
        expect(
          (await CourseModel.findOneBy({ id: course.id })).khourySectionGroupId,
        ).toBe(sg2);
        expect(
          await ProfSectionGroupsModel.findOneBy({ profId: u.id }),
        ).not.toBeNull();
        const stamp = (await UserModel.findOneByOrFail({ id: u.id }))
          .lastKhourySyncAt;
        expect(Date.now() - stamp.getTime()).toBeGreaterThan(23 * 3600_000);
      });

      it('first link (null id) never calls C', async () => {
        await run(null, sg1);
        expect(client.getRoster).not.toHaveBeenCalled();
      });

      it('an sg_1 course never calls C', async () => {
        await run(sg1, sg1b);
        expect(client.getRoster).not.toHaveBeenCalled();
      });

      it('null id still links', async () => {
        const c = await run(null, sg1);
        expect(c.khourySectionGroupId).toBe(sg1);
        expect(c.khouryRosterGeneratedAt).toEqual(stamp);
      });

      it('new id held by another course leaves the course unchanged', async () => {
        await CourseFactory.create({ khourySectionGroupId: sg1 });
        const c = await run(sg2, sg1);
        expect(c.khourySectionGroupId).toBe(sg2);
        expect(c.khouryRosterGeneratedAt).toEqual(stamp);
      });
    });
  });

  describe('B memberships', () => {
    const b = (role: string, id = 'sg_1') =>
      client.getCourses.mockResolvedValue({
        semester: sem,
        courses: [{ section_group_id: id, role }],
      });

    it('creates a missing membership', async () => {
      const course = await CourseFactory.create({
        khourySectionGroupId: 'sg_1',
      });
      b('TA');
      const u = await signIn('s@northeastern.edu');
      const uc = await UserCourseModel.findOneBy({
        userId: u.id,
        courseId: course.id,
      });
      expect(uc.role).toBe(Role.TA);
    });

    it('upgrades but never downgrades', async () => {
      const course = await CourseFactory.create({
        khourySectionGroupId: 'sg_1',
      });
      const u = await UserFactory.create({
        nuid: NUID,
        email: 's@northeastern.edu',
      });
      const uc = await UserCourseFactory.create({
        user: u,
        course,
        role: Role.STUDENT,
      });
      b('TA');
      await signIn('s@northeastern.edu');
      expect((await UserCourseModel.findOneBy({ id: uc.id })).role).toBe(
        Role.TA,
      );
      b('Student');
      await signIn('s@northeastern.edu');
      expect((await UserCourseModel.findOneBy({ id: uc.id })).role).toBe(
        Role.TA,
      );
    });

    it('skips groups with no course or a disabled course', async () => {
      await CourseFactory.create({
        khourySectionGroupId: 'sg_off',
        enabled: false,
      });
      client.getCourses.mockResolvedValue({
        semester: sem,
        courses: [
          { section_group_id: 'sg_off', role: 'Student' },
          { section_group_id: 'sg_none', role: 'Student' },
        ],
      });
      await signIn('s@northeastern.edu');
      expect(await UserCourseModel.count()).toBe(0);
    });
  });

  it('logs KhouryAdminError from A or B, leaves courses', async () => {
    const course = await CourseFactory.create({ khourySectionGroupId: 'sg_1' });
    const u = await UserFactory.create({
      nuid: NUID,
      email: 's@northeastern.edu',
    });
    const uc = await UserCourseFactory.create({
      user: u,
      course,
      role: Role.TA,
    });
    client.getSectionGroups.mockRejectedValue(new KhouryAdminError('down'));
    client.getCourses.mockRejectedValue(new KhouryAdminError('down'));
    await expect(service.onSignIn(u)).resolves.toBe(false);
    expect(await UserCourseModel.count()).toBe(1);
    expect((await UserCourseModel.findOneBy({ id: uc.id })).role).toBe(Role.TA);
  });

  it('keeps the A row and still applies B when A fails', async () => {
    const u = await UserFactory.create({
      nuid: NUID,
      email: 's@northeastern.edu',
    });
    const rows = [{ id: 'sg_old', name: 'Old', crns: [1], semester: sem }];
    await ProfSectionGroupsModel.create({
      profId: u.id,
      sectionGroups: rows,
    }).save();
    const course = await CourseFactory.create({ khourySectionGroupId: 'sg_1' });
    client.getSectionGroups.mockRejectedValue(new KhouryAdminError('down'));
    client.getCourses.mockResolvedValue({
      semester: sem,
      courses: [{ section_group_id: 'sg_1', role: 'TA' }],
    });
    await signIn('s@northeastern.edu');
    expect(
      (await ProfSectionGroupsModel.findOneBy({ profId: u.id })).sectionGroups,
    ).toEqual(rows);
    expect(
      (await UserCourseModel.findOneBy({ userId: u.id, courseId: course.id }))
        .role,
    ).toBe(Role.TA);
  });

  it('starts A and B together, before either resolves', async () => {
    await UserFactory.create({ nuid: NUID, email: 's@northeastern.edu' });
    let releaseA: () => void;
    client.getSectionGroups.mockReturnValue(
      new Promise((r) => {
        releaseA = () => r({ semester: sem, section_groups: [] });
      }),
    );
    const done = signIn('s@northeastern.edu');
    await new Promise((r) => setTimeout(r, 50));
    expect(client.getSectionGroups).toHaveBeenCalledTimes(1);
    expect(client.getCourses).toHaveBeenCalledTimes(1);
    releaseA();
    await done;
  });

  it('keeps A saved and does not throw when B fails', async () => {
    const u = await UserFactory.create({
      nuid: NUID,
      email: 's@northeastern.edu',
    });
    client.getSectionGroups.mockResolvedValue({
      semester: sem,
      section_groups: [{ id: 'sg_1', name: 'N', crns: [1] }],
    });
    client.getCourses.mockRejectedValue(new KhouryAdminError('down'));
    await signIn('s@northeastern.edu');
    expect(
      (await ProfSectionGroupsModel.findOneBy({ profId: u.id })).sectionGroups,
    ).toHaveLength(1);
  });

  it('a KhouryAdminError rejection from A is logged and B is still applied', async () => {
    const u = await UserFactory.create({
      nuid: NUID,
      email: 's@northeastern.edu',
    });
    const course = await CourseFactory.create({ khourySectionGroupId: 'sg_1' });
    client.getSectionGroups.mockImplementation(async () => {
      throw new KhouryAdminError('bad');
    });
    client.getCourses.mockResolvedValue({
      semester: sem,
      courses: [{ section_group_id: 'sg_1', role: 'TA' }],
    });
    await signIn('s@northeastern.edu');
    expect(
      (await UserCourseModel.findOneBy({ userId: u.id, courseId: course.id }))
        .role,
    ).toBe(Role.TA);
  });

  it('swallows the unique violation when linking a held id', async () => {
    const x = await CourseFactory.create({
      semester: await fall2026(),
      khourySectionGroupId: 'sg_120271000000000001',
    });
    const y = await CourseFactory.create({ semester: x.semester });
    await CourseSectionMappingModel.create({ crn: 7, courseId: y.id }).save();
    client.getSectionGroups.mockResolvedValue({
      semester: sem,
      section_groups: [{ id: 'sg_120271000000000001', name: 'CS', crns: [7] }],
    });
    await expect(signIn('p@northeastern.edu')).resolves.toBeDefined();
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(
        new RegExp(`Course ${y.id}\\b.*sg_120271000000000001`),
      ),
    );
    expect(
      (await CourseModel.findOneBy({ id: y.id })).khourySectionGroupId,
    ).toBeNull();
    expect(
      (await CourseModel.findOneBy({ id: x.id })).khourySectionGroupId,
    ).toBe('sg_120271000000000001');
  });

  describe('override and expires rows', () => {
    const run = async (
      row: { role: Role; override?: boolean; expires?: boolean },
      bRole: string,
    ) => {
      const course = await CourseFactory.create({
        khourySectionGroupId: 'sg_1',
      });
      const u = await UserFactory.create({
        nuid: NUID,
        email: 's@northeastern.edu',
      });
      const uc = await UserCourseFactory.create({ user: u, course, ...row });
      client.getCourses.mockResolvedValue({
        semester: sem,
        courses: [{ section_group_id: 'sg_1', role: bRole }],
      });
      await signIn('s@northeastern.edu');
      return UserCourseModel.findOneBy({ id: uc.id });
    };

    it('override Student row, B says TA: role and flag unchanged', async () => {
      const uc = await run({ role: Role.STUDENT, override: true }, 'TA');
      expect([uc.role, uc.override]).toEqual([Role.STUDENT, true]);
    });

    it('override TA row, B says TA: flag cleared', async () => {
      const uc = await run({ role: Role.TA, override: true }, 'TA');
      expect([uc.role, uc.override]).toEqual([Role.TA, false]);
    });

    it('self-enroll row, B says Student: both flags cleared', async () => {
      const uc = await run(
        { role: Role.STUDENT, override: true, expires: true },
        'Student',
      );
      expect([uc.role, uc.override, uc.expires]).toEqual([
        Role.STUDENT,
        false,
        false,
      ]);
    });

    it('self-enroll row, B says TA: upgraded, both flags cleared', async () => {
      const uc = await run(
        { role: Role.STUDENT, override: true, expires: true },
        'TA',
      );
      expect([uc.role, uc.override, uc.expires]).toEqual([
        Role.TA,
        false,
        false,
      ]);
    });

    it('normal expiring row, B says TA: upgraded and permanent', async () => {
      const uc = await run({ role: Role.STUDENT, expires: true }, 'TA');
      expect([uc.role, uc.expires]).toEqual([Role.TA, false]);
    });

    it('duplicate B entries on a manual pin: role and flag unchanged', async () => {
      const course = await CourseFactory.create({
        khourySectionGroupId: 'sg_120271000000000001',
      });
      const u = await UserFactory.create({
        nuid: NUID,
        email: 's@northeastern.edu',
      });
      const uc = await UserCourseFactory.create({
        user: u,
        course,
        role: Role.STUDENT,
        override: true,
      });
      client.getCourses.mockResolvedValue({
        semester: sem,
        courses: [
          { section_group_id: 'sg_120271000000000001', role: 'Student' },
          { section_group_id: 'sg_120271000000000001', role: 'TA' },
        ],
      });
      await signIn('s@northeastern.edu');
      const row = await UserCourseModel.findOneBy({ id: uc.id });
      expect([row.role, row.override]).toEqual([Role.STUDENT, true]);
    });

    it('duplicate B entries with no row: one TA membership', async () => {
      await CourseFactory.create({
        khourySectionGroupId: 'sg_120271000000000001',
      });
      client.getCourses.mockResolvedValue({
        semester: sem,
        courses: [
          { section_group_id: 'sg_120271000000000001', role: 'Student' },
          { section_group_id: 'sg_120271000000000001', role: 'TA' },
        ],
      });
      await signIn('s@northeastern.edu');
      const rows = await UserCourseModel.find();
      expect(rows.map((r) => r.role)).toEqual([Role.TA]);
    });
  });

  describe('concurrency and CRN fallthrough', () => {
    it('tries the next CRN when the first course belongs to another group', async () => {
      const semester = await fall2026();
      const x = await CourseFactory.create({
        semester,
        khourySectionGroupId: 'sg_other',
      });
      const y = await CourseFactory.create({ semester });
      await CourseSectionMappingModel.create({ crn: 1, courseId: x.id }).save();
      await CourseSectionMappingModel.create({ crn: 2, courseId: y.id }).save();
      client.getSectionGroups.mockResolvedValue({
        semester: sem,
        section_groups: [{ id: 'sg_1', name: 'CS', crns: [1, 2] }],
      });
      await signIn('p@northeastern.edu');
      expect(
        (await CourseModel.findOneBy({ id: y.id })).khourySectionGroupId,
      ).toBe('sg_1');
      expect(
        (await CourseModel.findOneBy({ id: x.id })).khourySectionGroupId,
      ).toBe('sg_other');
    });

    it('concurrent sign-ins of a professor leave one row with A groups', async () => {
      client.getSectionGroups.mockResolvedValue({
        semester: sem,
        section_groups: [{ id: 'sg_1', name: 'CS', crns: [1] }],
      });
      const u = await UserFactory.create({
        nuid: NUID,
        email: 'p@northeastern.edu',
      });
      await Promise.all([service.onSignIn(u), service.onSignIn(u)]);
      const rows = await ProfSectionGroupsModel.find();
      expect(rows).toHaveLength(1);
      expect(rows[0].sectionGroups).toEqual([
        { id: 'sg_1', name: 'CS', crns: [1], semester: sem },
      ]);
    });

    it('DB rejects a second legacy user with the same email', async () => {
      await UserFactory.create({ nuid: NUID, email: 'dup@northeastern.edu' });
      await expect(
        UserFactory.create({ nuid: NUID, email: 'dup@northeastern.edu' }),
      ).rejects.toMatchObject({ driverError: { code: '23505' } });
    });

    it('concurrent sign-ins create one membership', async () => {
      await UserFactory.create({ nuid: NUID, email: 's@northeastern.edu' });
      await CourseFactory.create({ khourySectionGroupId: 'sg_1' });
      client.getCourses.mockResolvedValue({
        semester: sem,
        courses: [{ section_group_id: 'sg_1', role: 'Student' }],
      });
      await Promise.all([
        signIn('s@northeastern.edu'),
        signIn('s@northeastern.edu'),
      ]);
      expect(await UserCourseModel.count()).toBe(1);
    });
  });

  describe('syncIfDue', () => {
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000);
    const synced = async (u: UserModel) =>
      (await UserModel.findOneByOrFail({ id: u.id })).lastKhourySyncAt;

    it('syncs a never-synced user and records the time', async () => {
      const u = await UserFactory.create({
        nuid: NUID,
        email: 's@northeastern.edu',
      });
      await service.syncIfDue(u);
      expect(client.getSectionGroups).toHaveBeenCalledTimes(1);
      expect(client.getCourses).toHaveBeenCalledTimes(1);
      expect(await synced(u)).not.toBeNull();
    });

    it('does nothing when synced 1 hour ago', async () => {
      const u = await UserFactory.create({
        nuid: NUID,
        email: 's@northeastern.edu',
        lastKhourySyncAt: hoursAgo(1),
      });
      await service.syncIfDue(u);
      expect(client.getSectionGroups).not.toHaveBeenCalled();
      expect(client.getCourses).not.toHaveBeenCalled();
    });

    it('syncs when synced 25 hours ago', async () => {
      const u = await UserFactory.create({
        nuid: NUID,
        email: 's@northeastern.edu',
        lastKhourySyncAt: hoursAgo(25),
      });
      await service.syncIfDue(u);
      expect(client.getSectionGroups).toHaveBeenCalledTimes(1);
      expect(Date.now() - (await synced(u)).getTime()).toBeLessThan(60_000);
    });

    it('two concurrent calls run one sync', async () => {
      const u = await UserFactory.create({
        nuid: NUID,
        email: 's@northeastern.edu',
      });
      await Promise.all([service.syncIfDue(u), service.syncIfDue(u)]);
      expect(client.getSectionGroups).toHaveBeenCalledTimes(1);
    });

    it('B runs with the NUID; a null NUID skips B and A still runs', async () => {
      const u = await UserFactory.create({
        nuid: NUID,
        email: 's@northeastern.edu',
      });
      await service.syncIfDue(u);
      expect(client.getCourses).toHaveBeenCalledWith(
        's@northeastern.edu',
        sem,
        NUID,
      );
      client.getCourses.mockClear();
      const v = await UserFactory.create({
        nuid: null,
        email: 't@northeastern.edu',
      });
      await service.syncIfDue(v);
      expect(client.getCourses).not.toHaveBeenCalled();
      expect(client.getSectionGroups).toHaveBeenLastCalledWith(
        't@northeastern.edu',
        sem,
      );
      expect(warn).toHaveBeenCalledWith(
        `Skipping Khoury Admin B: user ${v.id} has no NUID`,
      );
      // NOTE: a skipped B is not a failure, so the stamp keeps the full 24h
      expect(Date.now() - (await synced(v)).getTime()).toBeLessThan(60_000);
    });

    it('a recent in-memory stamp returns early without touching the DB', async () => {
      const u = await UserFactory.create({
        nuid: NUID,
        email: 's@northeastern.edu',
        lastKhourySyncAt: hoursAgo(1),
      });
      const spy = jest.spyOn(UserModel, 'createQueryBuilder');
      try {
        await service.syncIfDue(u);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
      expect(client.getSectionGroups).not.toHaveBeenCalled();
    });

    it('a spaces-only NUID skips B; a padded NUID is sent trimmed', async () => {
      const blank = await UserFactory.create({
        nuid: '   ',
        email: 'b@northeastern.edu',
      });
      await service.syncIfDue(blank);
      expect(client.getSectionGroups).toHaveBeenCalledTimes(1);
      expect(client.getCourses).not.toHaveBeenCalled();
      const padded = await UserFactory.create({
        nuid: ` ${NUID} `,
        email: 'p@northeastern.edu',
      });
      await service.syncIfDue(padded);
      expect(client.getCourses).toHaveBeenCalledWith(
        'p@northeastern.edu',
        sem,
        NUID,
      );
    });

    it('an unexpected error saving A does not stop B, and is rethrown', async () => {
      const course = await CourseFactory.create({
        khourySectionGroupId: 'sg_1',
      });
      const u = await UserFactory.create({
        nuid: NUID,
        email: 's@northeastern.edu',
      });
      client.getSectionGroups.mockResolvedValue({
        semester: sem,
        section_groups: [{ id: 'sg_9', name: 'N', crns: [1] }],
      });
      client.getCourses.mockResolvedValue({
        semester: sem,
        courses: [{ section_group_id: 'sg_1', role: 'TA' }],
      });
      const spy = jest
        .spyOn(ProfSectionGroupsModel, 'upsert')
        .mockRejectedValue(new Error('db down'));
      try {
        await expect(service.syncIfDue(u)).rejects.toMatchObject({
          message: 'Khoury Admin A failed',
          cause: { message: 'db down' },
        });
      } finally {
        spy.mockRestore();
      }
      expect(
        (await UserCourseModel.findOneBy({ userId: u.id, courseId: course.id }))
          .role,
      ).toBe(Role.TA);
    });

    it('a falsy rejection from A still makes syncIfDue reject', async () => {
      const u = await UserFactory.create({
        nuid: NUID,
        email: 's@northeastern.edu',
      });
      client.getSectionGroups.mockRejectedValue(undefined);
      await expect(service.syncIfDue(u)).rejects.toMatchObject({
        message: 'Khoury Admin A failed',
      });
      // NOTE: a thrown sync also releases the claim
      expect(Date.now() - (await synced(u)).getTime()).toBeGreaterThan(
        23 * 3600_000,
      );
    });

    it('an unexpected B failure keeps the saved A row and rethrows', async () => {
      const u = await UserFactory.create({
        nuid: NUID,
        email: 's@northeastern.edu',
      });
      client.getSectionGroups.mockResolvedValue({
        semester: sem,
        section_groups: [{ id: 'sg_1', name: 'N', crns: [1] }],
      });
      const boom = new Error('b boom');
      client.getCourses.mockRejectedValue(boom);
      await expect(service.syncIfDue(u)).rejects.toMatchObject({
        message: 'Khoury Admin B failed',
        cause: boom,
      });
      expect(
        (await ProfSectionGroupsModel.findOneBy({ profId: u.id }))
          .sectionGroups,
      ).toHaveLength(1);
    });

    it('a blank email skips both A and B with a warning', async () => {
      const u = await UserFactory.create({ nuid: NUID, email: '  ' });
      await service.syncIfDue(u);
      expect(client.getSectionGroups).not.toHaveBeenCalled();
      expect(client.getCourses).not.toHaveBeenCalled(); // no email to ask with
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('no email'));
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('no NUID'));
    });

    it('logging: unexpected errors are not logged by the service; a KhouryAdminError warns once', async () => {
      const u = await UserFactory.create({
        nuid: NUID,
        email: 's@northeastern.edu',
      });
      client.getSectionGroups.mockRejectedValue(undefined);
      client.getCourses.mockRejectedValue(new Error('b boom'));
      const err = await service.onSignIn(u).catch((e) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err.errors.map((x) => x.message)).toEqual([
        'Khoury Admin A failed',
        'Khoury Admin B failed',
      ]);
      expect(err.errors[0].cause).toBeUndefined();
      expect(err.errors[1].cause.message).toBe('b boom');
      expect(error).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();

      client.getSectionGroups.mockResolvedValue({
        semester: sem,
        section_groups: [],
      });
      client.getCourses.mockRejectedValue(new KhouryAdminError('down'));
      await expect(service.onSignIn(u)).resolves.toBe(false);
      expect(error).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('a throwing claim UPDATE rejects syncIfDue and calls no client', async () => {
      const u = await UserFactory.create({
        nuid: NUID,
        email: 's@northeastern.edu',
      });
      const spy = jest
        .spyOn(UserModel, 'createQueryBuilder')
        .mockImplementation(() => {
          throw new Error('db down');
        });
      try {
        await expect(service.syncIfDue(u)).rejects.toThrow('db down');
      } finally {
        spy.mockRestore();
      }
      expect(client.getSectionGroups).not.toHaveBeenCalled();
    });

    it('client failure keeps memberships, resolves, and keeps the timestamp', async () => {
      const course = await CourseFactory.create({
        khourySectionGroupId: 'sg_1',
      });
      const u = await UserFactory.create({
        nuid: NUID,
        email: 's@northeastern.edu',
      });
      await UserCourseFactory.create({ user: u, course, role: Role.TA });
      client.getSectionGroups.mockRejectedValue(new KhouryAdminError('down'));
      client.getCourses.mockRejectedValue(new KhouryAdminError('down'));
      await expect(service.syncIfDue(u)).resolves.toBeUndefined();
      expect(await UserCourseModel.count()).toBe(1);
      expect(await synced(u)).not.toBeNull();
    });

    describe('retry after a failed sync', () => {
      const MIN = 60_000;
      const reload = (u: UserModel) => UserModel.findOneByOrFail({ id: u.id });
      // NOTE: simulates time passing by moving the stored stamp back
      const age = async (u: UserModel, minutes: number) =>
        UserModel.update(u.id, {
          lastKhourySyncAt: new Date(
            (await synced(u)).getTime() - minutes * MIN,
          ),
        });
      let u: UserModel;
      beforeEach(async () => {
        u = await UserFactory.create({
          nuid: NUID,
          email: 's@northeastern.edu',
        });
      });

      it('a partial failure (A ok, B rejected) is due again after 15 minutes, not 24h', async () => {
        client.getCourses.mockRejectedValue(new KhouryAdminError('down'));
        await expect(service.syncIfDue(u)).resolves.toBeUndefined();
        const due = (await synced(u)).getTime() + 24 * 3600_000;
        expect(Math.abs(due - (Date.now() + 15 * MIN))).toBeLessThan(MIN);
        expect(u.lastKhourySyncAt).toEqual(await synced(u)); // in-memory stamp follows

        client.getSectionGroups.mockClear();
        await service.syncIfDue(await reload(u));
        expect(client.getSectionGroups).not.toHaveBeenCalled(); // not yet due

        await age(u, 16);
        await service.syncIfDue(await reload(u));
        expect(client.getSectionGroups).toHaveBeenCalledTimes(1);
      });

      it('A rejected with a KhouryAdminError, B ok: due again in 15 minutes', async () => {
        client.getSectionGroups.mockRejectedValue(new KhouryAdminError('down'));
        await expect(service.syncIfDue(u)).resolves.toBeUndefined();
        expect(client.getCourses).toHaveBeenCalledTimes(1);
        const due = (await synced(u)).getTime() + 24 * 3600_000;
        expect(Math.abs(due - (Date.now() + 15 * MIN))).toBeLessThan(MIN);
      });

      it('a successful sync keeps the full 24h', async () => {
        await service.syncIfDue(u);
        expect(Date.now() - (await synced(u)).getTime()).toBeLessThan(MIN);
        await age(u, 16);
        client.getSectionGroups.mockClear();
        await service.syncIfDue(await reload(u));
        expect(client.getSectionGroups).not.toHaveBeenCalled();
      });

      it('the rollback does not clobber a newer stamp', async () => {
        const newer = new Date(Date.now() + 5 * MIN);
        client.getSectionGroups.mockImplementation(async () => {
          await UserModel.update(u.id, { lastKhourySyncAt: newer });
          throw new KhouryAdminError('down');
        });
        await service.syncIfDue(u);
        expect(await synced(u)).toEqual(newer);
      });

      it('a failing rollback is logged and does not replace the sync result', async () => {
        const real = UserModel.createQueryBuilder.bind(UserModel);
        const spy = jest
          .spyOn(UserModel, 'createQueryBuilder')
          .mockImplementationOnce(real)
          .mockImplementationOnce(() => {
            throw new Error('release boom');
          });
        client.getSectionGroups.mockRejectedValue(new KhouryAdminError('down'));
        try {
          await expect(service.syncIfDue(u)).resolves.toBeUndefined();
        } finally {
          spy.mockRestore();
        }
        expect(error).toHaveBeenCalledWith(
          expect.stringContaining('claim release failed'),
        );
        expect(error.mock.calls[0][0]).toContain('release boom');
      });
    });
  });

  describe('syncRoster', () => {
    const GID = 'sg_120271000000000001';
    const FAILED = "Couldn't reach Khoury Admin, kept the current roster";
    const AT = '2026-09-01T12:00:00Z';
    const person = (nuid: string, email = `p${nuid}@northeastern.edu`) => ({
      email,
      nuid,
      first_name: 'First',
      last_name: '',
    });
    type P = ReturnType<typeof person>;
    const roster = (
      o: {
        professors?: P[];
        tas?: P[];
        students?: P[];
        sections?: { crn: number; students: P[] }[];
        at?: string;
      } = {},
    ) => ({
      id: GID,
      name: 'CS 2500',
      semester: sem,
      generated_at: o.at ?? AT,
      professors: o.professors ?? [],
      tas: o.tas ?? [],
      sections: o.sections ?? [{ crn: 10234, students: o.students ?? [] }],
    });
    const linked = (extra = {}) =>
      CourseFactory.create({ khourySectionGroupId: GID, ...extra });
    // NOTE: a Keycloak user carries a sub and a NUID; a legacy row has neither
    const kc = (nuid: string, email = `kc${nuid}@northeastern.edu`) =>
      UserFactory.create({ nuid, keycloakSub: `sub-${nuid}`, email });
    const legacy = (email: string) => UserFactory.create({ email });
    const member = (
      user: UserModel,
      course: CourseModel,
      role = Role.STUDENT,
      override = false,
    ) => UserCourseFactory.create({ user, course, role, override });
    // [userId, role, override] per membership, by user id
    const rows = async (course: CourseModel) =>
      (
        await UserCourseModel.find({
          where: { courseId: course.id },
          order: { userId: 'ASC' },
        })
      ).map((r) => [r.userId, r.role, r.override]);
    const stamp = async (course: CourseModel) =>
      (await CourseModel.findOneBy({ id: course.id })).khouryRosterGeneratedAt;
    const crns = async (course: CourseModel) =>
      (
        await CourseSectionMappingModel.find({
          where: { courseId: course.id },
          order: { crn: 'ASC' },
        })
      ).map((m) => m.crn);
    const sync = async (course: CourseModel) =>
      service.syncRoster(await CourseModel.findOneBy({ id: course.id }));

    it('unlinked course: failed, client not called, no writes', async () => {
      const course = await CourseFactory.create();
      const u = await kc('000000001');
      await member(u, course);
      expect(await sync(course)).toEqual({
        status: 'failed',
        message: "Course isn't linked to Khoury Admin yet",
      });
      expect(client.getRoster).not.toHaveBeenCalled();
      expect(await rows(course)).toEqual([[u.id, Role.STUDENT, false]]);
    });

    it.each([
      ['a client error', () => Promise.reject(new KhouryAdminError('down'))],
      ['a 404', () => Promise.resolve(null)],
    ])('%s: failed, nobody removed, no writes', async (_, impl) => {
      const course = await linked();
      const u = await kc('000000001');
      await member(u, course);
      client.getRoster.mockImplementation(impl);
      expect(await sync(course)).toEqual({ status: 'failed', message: FAILED });
      expect(await rows(course)).toEqual([[u.id, Role.STUDENT, false]]);
      expect(await stamp(course)).toBeNull();
      expect(await crns(course)).toEqual([]);
    });

    it.each([
      ['older', '2026-09-01T11:00:00Z'],
      ['equal', AT],
    ])(
      'late arrival (%s generated_at): unchanged, no writes',
      async (_, at) => {
        const course = await linked({ khouryRosterGeneratedAt: new Date(AT) });
        await kc('000000001');
        client.getRoster.mockResolvedValue(
          roster({ at, students: [person('000000001')] }),
        );
        expect((await sync(course)).status).toBe('unchanged');
        expect(await rows(course)).toEqual([]);
        expect(await crns(course)).toEqual([]);
        expect(await stamp(course)).toEqual(new Date(AT));
      },
    );

    it('never creates users; saves generated_at', async () => {
      const course = await linked();
      client.getRoster.mockResolvedValue(
        roster({ students: [person('000000001')] }),
      );
      const before = await UserModel.count();
      expect((await sync(course)).status).toBe('updated'); // the CRN was added
      expect(await UserModel.count()).toBe(before);
      expect(await rows(course)).toEqual([]);
      expect(await stamp(course)).toEqual(new Date(AT));
    });

    it('matches by NUID first, then legacy rows by normalized email, never a Keycloak user by email', async () => {
      const course = await linked();
      const byNuid = await kc('000000001', 'other@northeastern.edu');
      // NOTE: same email as the NUID person, but the NUID match wins
      await legacy('a@northeastern.edu');
      const old = await legacy('b@northeastern.edu');
      await kc('000000099', 'c@northeastern.edu');
      // NOTE: the stored side is normalized too
      const husky = await legacy('D@Husky.NEU.edu');
      client.getRoster.mockResolvedValue(
        roster({
          students: [
            person('000000001', 'a@northeastern.edu'),
            person('000000002', 'B@Husky.NEU.edu'),
            person('000000003', 'c@northeastern.edu'),
            person('000000004', 'd@northeastern.edu'),
          ],
        }),
      );
      expect((await sync(course)).status).toBe('updated');
      expect(await rows(course)).toEqual([
        [byNuid.id, Role.STUDENT, false],
        [old.id, Role.STUDENT, false],
        [husky.id, Role.STUDENT, false],
      ]);
    });

    it('matches a legacy row whose stored email has surrounding spaces and the husky alias', async () => {
      const course = await linked();
      const u = await legacy(' Foo@husky.neu.edu ');
      client.getRoster.mockResolvedValue(
        roster({ students: [person('000000001', 'foo@northeastern.edu')] }),
      );
      await sync(course);
      expect(await rows(course)).toEqual([[u.id, Role.STUDENT, false]]);
    });

    it('skips and logs a person whose email matches more than one legacy row', async () => {
      const course = await linked();
      const dup = await legacy('dup@northeastern.edu');
      await legacy('DUP@northeastern.edu');
      // NOTE: one duplicate is already a member; it must not be removed. Two listed members keep the brake out of the way.
      await member(dup, course);
      const listed = [await kc('000000002'), await kc('000000003')];
      for (const u of listed) await member(u, course);
      client.getRoster.mockResolvedValue(
        roster({
          students: [
            person('000000001', 'dup@northeastern.edu'),
            person('000000002'),
            person('000000003'),
          ],
        }),
      );
      await sync(course);
      expect(await rows(course)).toEqual([
        [dup.id, Role.STUDENT, false],
        ...listed.map((u) => [u.id, Role.STUDENT, false]),
      ]);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('more than one legacy row'),
      );
    });

    it('a person in several lists keeps every email for the legacy fallback', async () => {
      const course = await linked();
      const u = await legacy('first@northeastern.edu');
      client.getRoster.mockResolvedValue(
        roster({
          tas: [person('000000001', 'first@northeastern.edu')],
          students: [person('000000001', 'second@northeastern.edu')],
        }),
      );
      await sync(course);
      expect(await rows(course)).toEqual([[u.id, Role.TA, false]]);
    });

    it('course disabled (checked on the locked row, not the caller copy): failed, no writes', async () => {
      const course = await linked();
      const u = await kc('000000001');
      await member(await kc('000000002'), course);
      client.getRoster.mockResolvedValue(
        roster({ students: [person('000000001')] }),
      );
      // NOTE: the caller's object still says enabled
      const stale = await CourseModel.findOneBy({ id: course.id });
      await CourseModel.update(course.id, { enabled: false });
      expect(await service.syncRoster(stale)).toEqual({
        status: 'failed',
        message: 'Course is disabled',
      });
      expect((await rows(course)).map((r) => r[0])).not.toContain(u.id);
      expect(await UserCourseModel.count()).toBe(1);
      expect(await crns(course)).toEqual([]);
      expect(await stamp(course)).toBeNull();
    });

    it('held memberships are left out of both sides of the brake: 2 drops of 4 apply', async () => {
      const course = await linked();
      const queue = await QueueFactory.create({ course });
      const tas = [await kc('000000001'), await kc('000000002')];
      for (const ta of tas)
        await QuestionGroupFactory.create({
          creator: await member(ta, course, Role.TA),
          queue,
        });
      const drops = [await kc('000000003'), await kc('000000004')];
      const stay = [await kc('000000005'), await kc('000000006')];
      for (const u of [...drops, ...stay]) await member(u, course);
      client.getRoster.mockResolvedValue(
        roster({ students: [person('000000005'), person('000000006')] }),
      );
      expect((await sync(course)).status).toBe('updated');
      expect(await rows(course)).toEqual([
        [tas[0].id, Role.TA, false],
        [tas[1].id, Role.TA, false],
        [stay[0].id, Role.STUDENT, false],
        [stay[1].id, Role.STUDENT, false],
      ]);
    });

    it('course re-linked during the fetch: failed with its own message, no writes', async () => {
      const course = await linked();
      await kc('000000001');
      client.getRoster.mockImplementation(async () => {
        await CourseModel.update(course.id, {
          khourySectionGroupId: 'sg_120271000000000009',
        });
        return roster({ students: [person('000000001')] });
      });
      expect(await sync(course)).toEqual({
        status: 'failed',
        message: 'Course was re-linked, try again',
      });
      expect(await rows(course)).toEqual([]);
      expect(await crns(course)).toEqual([]);
      expect(await stamp(course)).toBeNull();
    });

    it('a membership a sign-in inserts between the read and the insert is not duplicated', async () => {
      const course = await linked();
      const u = await kc('000000001');
      client.getRoster.mockResolvedValue(
        roster({ students: [person('000000001')] }),
      );
      const real = EntityManager.prototype.query;
      let raced = false;
      jest
        .spyOn(EntityManager.prototype, 'query')
        .mockImplementation(async function (
          this: EntityManager,
          ...args: any[]
        ) {
          if (!raced && String(args[0]).includes('pg_advisory_xact_lock')) {
            raced = true;
            // NOTE: another connection commits the row, as a concurrent sign-in would
            await UserCourseModel.create({
              userId: u.id,
              courseId: course.id,
              role: Role.STUDENT,
            }).save();
          }
          return (real as any).apply(this, args);
        });
      await sync(course);
      jest.restoreAllMocks();
      expect(raced).toBe(true);
      expect(await rows(course)).toEqual([[u.id, Role.STUDENT, false]]);
    });

    it('a dropped TA who created a question group keeps the membership; other removals still happen', async () => {
      const course = await linked();
      const ta = await kc('000000001');
      const gone = await kc('000000002');
      const stay = [await kc('000000003'), await kc('000000004')];
      const taRow = await member(ta, course, Role.TA);
      await member(gone, course);
      for (const u of stay) await member(u, course);
      await QuestionGroupFactory.create({
        creator: taRow,
        queue: await QueueFactory.create({ course }),
      });
      client.getRoster.mockResolvedValue(
        roster({ students: [person('000000003'), person('000000004')] }),
      );
      expect((await sync(course)).status).toBe('updated');
      expect(await rows(course)).toEqual([
        [ta.id, Role.TA, false],
        [stay[0].id, Role.STUDENT, false],
        [stay[1].id, Role.STUDENT, false],
      ]);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('referenced by a question group'),
      );
    });

    describe('expires rows', () => {
      const run = async (
        row: { role: Role; override: boolean; expires: boolean },
        list: 'tas' | 'students',
      ) => {
        const course = await linked();
        const u = await kc('000000001');
        const uc = await UserCourseFactory.create({ user: u, course, ...row });
        client.getRoster.mockResolvedValue(
          roster({ [list]: [person('000000001')] }),
        );
        const res = await sync(course);
        const r = await UserCourseModel.findOneBy({ id: uc.id });
        return [res.status, r.role, r.override, r.expires];
      };

      it('self-enroll placeholder confirmed as student: both flags cleared', async () => {
        expect(
          await run(
            { role: Role.STUDENT, override: true, expires: true },
            'students',
          ),
        ).toEqual(['updated', Role.STUDENT, false, false]);
      });

      it('self-enroll placeholder listed as TA: takes the TA role, both flags cleared', async () => {
        expect(
          await run(
            { role: Role.STUDENT, override: true, expires: true },
            'tas',
          ),
        ).toEqual(['updated', Role.TA, false, false]);
      });

      it('non-override expiring row listed: becomes permanent', async () => {
        expect(
          await run(
            { role: Role.STUDENT, override: false, expires: true },
            'students',
          ),
        ).toEqual(['updated', Role.STUDENT, false, false]);
      });
    });

    it('skips a CRN another course holds in the same semester; adds it when that course is in another semester', async () => {
      const semester = await fall2026();
      const course = await linked({ semester });
      const sibling = await CourseFactory.create({ semester });
      const other = await CourseFactory.create();
      await CourseSectionMappingModel.create({
        crn: 10234,
        courseId: sibling.id,
      }).save();
      await CourseSectionMappingModel.create({
        crn: 10235,
        courseId: other.id,
      }).save();
      client.getRoster.mockResolvedValue(
        roster({
          sections: [
            { crn: 10234, students: [] },
            { crn: 10235, students: [] },
          ],
        }),
      );
      expect((await sync(course)).status).toBe('updated');
      expect(await crns(course)).toEqual([10235]);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('CRN 10234 is already registered'),
      );
    });

    it('a person in more than one list gets the highest role', async () => {
      const course = await linked();
      const u = await kc('000000001');
      client.getRoster.mockResolvedValue(
        roster({
          tas: [person('000000001')],
          students: [person('000000001')],
        }),
      );
      await sync(course);
      expect(await rows(course)).toEqual([[u.id, Role.TA, false]]);
    });

    it('removes unlisted Keycloak and legacy students; keeps override rows and professors (removal test)', async () => {
      const course = await linked();
      const kcGone = await kc('000000001');
      const legacyGone = await legacy('gone@northeastern.edu');
      const kept1 = await kc('000000002');
      const kept2 = await legacy('kept@northeastern.edu');
      const pinned = await kc('000000003');
      const prof = await kc('000000004');
      for (const u of [kcGone, legacyGone, kept1, kept2])
        await member(u, course);
      await member(pinned, course, Role.STUDENT, true);
      await member(prof, course, Role.PROFESSOR);
      const listed = roster({
        students: [
          person('000000002'),
          person('000000005', 'kept@northeastern.edu'),
        ],
      });

      // NOTE: a failing or 404ing roster call removes nobody
      client.getRoster.mockRejectedValueOnce(new KhouryAdminError('down'));
      expect((await sync(course)).status).toBe('failed');
      client.getRoster.mockResolvedValueOnce(null);
      expect((await sync(course)).status).toBe('failed');
      expect(await UserCourseModel.count()).toBe(6);

      // NOTE: 2 of 4 eligible members removed is exactly 50%, so it applies
      client.getRoster.mockResolvedValue(listed);
      expect(await sync(course)).toEqual({
        status: 'updated',
        message: 'Roster updated',
      });
      expect(await rows(course)).toEqual([
        [kept1.id, Role.STUDENT, false],
        [kept2.id, Role.STUDENT, false],
        [pinned.id, Role.STUDENT, true],
        [prof.id, Role.PROFESSOR, false],
      ]);
    });

    it('override rows: role never changed; flag cleared only when C lists the same role', async () => {
      const course = await linked();
      const a = await kc('000000001');
      const b = await kc('000000002');
      await member(a, course, Role.STUDENT, true);
      await member(b, course, Role.TA, true);
      client.getRoster.mockResolvedValue(
        roster({ tas: [person('000000001'), person('000000002')] }),
      );
      await sync(course);
      expect(await rows(course)).toEqual([
        [a.id, Role.STUDENT, true],
        [b.id, Role.TA, false],
      ]);
    });

    it('non-override rows follow the roster (TA downgraded to student); professors never downgraded', async () => {
      const course = await linked();
      const ta = await kc('000000001');
      const prof = await kc('000000002');
      await member(ta, course, Role.TA);
      await member(prof, course, Role.PROFESSOR);
      client.getRoster.mockResolvedValue(
        roster({ students: [person('000000001'), person('000000002')] }),
      );
      expect((await sync(course)).status).toBe('updated');
      expect(await rows(course)).toEqual([
        [ta.id, Role.STUDENT, false],
        [prof.id, Role.PROFESSOR, false],
      ]);
    });

    it('safety brake: more than 50% removed is skipped with no writes', async () => {
      const course = await linked();
      const users = [
        await kc('000000001'),
        await kc('000000002'),
        await kc('000000003'),
      ];
      for (const u of users) await member(u, course);
      await kc('000000009');
      client.getRoster.mockResolvedValue(
        roster({ students: [person('000000001'), person('000000009')] }),
      );
      const res = await sync(course);
      expect(res.status).toBe('skipped');
      expect(res.message).toEqual(expect.any(String));
      expect(await rows(course)).toEqual(
        users.map((u) => [u.id, Role.STUDENT, false]),
      );
      expect(await crns(course)).toEqual([]);
      expect(await stamp(course)).toBeNull();
    });

    describe('migrated duplicates (legacy row + Keycloak user with the same email)', () => {
      const nuid = (i: number) => String(100 + i).padStart(9, '0');
      // NOTE: n people each with a legacy member row and a Keycloak member row (same email, NUID only on the Keycloak user)
      const dupes = async (course: CourseModel, n: number) => {
        const legacyRows: UserModel[] = [];
        for (let i = 0; i < n; i++) {
          const email = `dup${i}@northeastern.edu`;
          const l = await legacy(email);
          await member(l, course);
          await member(await kc(nuid(i), email), course);
          legacyRows.push(l);
        }
        return legacyRows;
      };
      const listedDupes = (n: number) =>
        [...Array(n).keys()].map((i) =>
          person(nuid(i), `dup${i}@northeastern.edu`),
        );

      it('10 duplicates + 1 real drop: updated, every legacy duplicate removed', async () => {
        const course = await linked();
        const legacyRows = await dupes(course, 10);
        const drop = await kc('000000001');
        await member(drop, course);
        client.getRoster.mockResolvedValue(
          roster({ students: listedDupes(10) }),
        );
        expect((await sync(course)).status).toBe('updated');
        const left = (await rows(course)).map((r) => r[0]);
        expect(left).toHaveLength(10);
        for (const u of [...legacyRows, drop]) expect(left).not.toContain(u.id);
      });

      it('real drops alone over 50%: still skipped', async () => {
        const course = await linked();
        await dupes(course, 2);
        for (let i = 1; i <= 4; i++)
          await member(await kc(`00000000${i}`), course);
        await member(await kc('000000009'), course);
        client.getRoster.mockResolvedValue(
          roster({ students: [...listedDupes(2), person('000000009')] }),
        );
        expect((await sync(course)).status).toBe('skipped');
        expect(await UserCourseModel.count()).toBe(9);
      });

      it('a legacy row matching a Keycloak user not on the roster counts as a real drop', async () => {
        const course = await linked();
        for (let i = 0; i < 2; i++) {
          const email = `x${i}@northeastern.edu`;
          await member(await legacy(email), course);
          await kc(nuid(i), email); // NOTE: not listed by C
        }
        await member(await kc('000000009'), course);
        client.getRoster.mockResolvedValue(
          roster({ students: [person('000000009')] }),
        );
        expect((await sync(course)).status).toBe('skipped');
        expect(await UserCourseModel.count()).toBe(3);
      });
    });

    it('safety brake is exempt when there are no eligible members', async () => {
      const course = await linked();
      const prof = await kc('000000001');
      await member(prof, course, Role.PROFESSOR);
      const u = await kc('000000002');
      client.getRoster.mockResolvedValue(
        roster({ students: [person('000000002')] }),
      );
      expect((await sync(course)).status).toBe('updated');
      expect(await rows(course)).toEqual([
        [prof.id, Role.PROFESSOR, false],
        [u.id, Role.STUDENT, false],
      ]);
    });

    it('adds new CRNs and never deletes existing ones', async () => {
      const course = await linked();
      await CourseSectionMappingModel.create({
        crn: 99999,
        courseId: course.id,
      }).save();
      await CourseSectionMappingModel.create({
        crn: 10234,
        courseId: course.id,
      }).save();
      client.getRoster.mockResolvedValue(
        roster({
          sections: [
            { crn: 10234, students: [] },
            { crn: 10235, students: [] },
          ],
        }),
      );
      expect((await sync(course)).status).toBe('updated');
      expect(await crns(course)).toEqual([10234, 10235, 99999]);
    });

    it('same roster twice: the second run is unchanged even with a newer generated_at', async () => {
      const course = await linked();
      await kc('000000001');
      client.getRoster.mockResolvedValue(
        roster({ students: [person('000000001')] }),
      );
      expect((await sync(course)).status).toBe('updated');
      const later = '2026-09-02T12:00:00Z';
      client.getRoster.mockResolvedValue(
        roster({ at: later, students: [person('000000001')] }),
      );
      expect(await sync(course)).toEqual({
        status: 'unchanged',
        message: 'No changes',
      });
      // NOTE: the stamp still moves forward; it just doesn't count as a change
      expect(await stamp(course)).toEqual(new Date(later));
    });

    it('rolls everything back when a write fails mid-sync', async () => {
      const course = await linked();
      const gone = await kc('000000001');
      const stay = await kc('000000002');
      await member(gone, course);
      await member(stay, course, Role.TA);
      await kc('000000003');
      client.getRoster.mockResolvedValue(
        roster({ students: [person('000000002'), person('000000003')] }),
      );
      const real = EntityManager.prototype.save;
      let calls = 0;
      jest
        .spyOn(EntityManager.prototype, 'save')
        .mockImplementation(function (this: EntityManager, ...args: any[]) {
          if (++calls === 2) return Promise.reject(new Error('boom'));
          return (real as any).apply(this, args);
        });
      await expect(sync(course)).rejects.toThrow('boom');
      jest.restoreAllMocks();
      expect(calls).toBe(2);
      expect(await rows(course)).toEqual([
        [gone.id, Role.STUDENT, false],
        [stay.id, Role.TA, false],
      ]);
      expect(await crns(course)).toEqual([]);
      expect(await stamp(course)).toBeNull();
    });
  });

  describe('syncAllRosters', () => {
    const link = (n: number, extra = {}) =>
      CourseFactory.create({
        enabled: true,
        khourySectionGroupId: `sg_12027100000000000${n}`,
        ...extra,
      });

    it('syncs only enabled linked courses and survives every kind of failure', async () => {
      // NOTE: the factory ignores `id`, so ids are rewritten after creation: creation order is the reverse of id order, and only ORDER BY id puts them right
      const mk = async (n: number, id: number, extra = {}) => {
        const course = await link(n, extra);
        await CourseModel.update(course.id, { id });
        course.id = id;
        return course;
      };
      const d = await mk(6, 1060);
      await mk(3, 1030, { enabled: false });
      const b = await mk(4, 1020);
      await mk(2, 1025, { khourySectionGroupId: null });
      const c = await mk(5, 1040);
      const a = await mk(1, 1010);
      const spy = jest
        .spyOn(service, 'syncRoster')
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValueOnce({ status: 'failed', message: 'nope' })
        .mockRejectedValueOnce('str' as any)
        .mockResolvedValueOnce({ status: 'skipped', message: 'brake' });
      const info = jest
        .spyOn((service as any).logger, 'log')
        .mockImplementation(() => undefined);

      await service.syncAllRosters();

      expect(spy.mock.calls.map(([x]) => x.id)).toEqual([
        a.id,
        b.id,
        c.id,
        d.id,
      ]);
      // one string argument each, never the raw error
      expect(error.mock.calls.map((x) => x.length)).toEqual([1, 1]);
      expect(error.mock.calls[0][0]).toContain('boom');
      expect(error.mock.calls[1][0]).toContain('str');
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls[0][0]).toContain('failed');
      expect(warn.mock.calls[1][0]).toContain('skipped');
      expect(info).not.toHaveBeenCalled();
    });

    it('reloads each course: a re-linked one uses its new group id, an unlinked one is skipped', async () => {
      const a = await link(1);
      const b = await link(2);
      const c = await link(3);
      const spy = jest
        .spyOn(service, 'syncRoster')
        .mockImplementation(async (course) => {
          // while a runs, re-link b and unlink c
          if (course.id === a.id) {
            await CourseModel.update(b.id, {
              khourySectionGroupId: 'sg_120271000000000099',
            });
            await CourseModel.update(c.id, { khourySectionGroupId: null });
          }
          return { status: 'unchanged', message: '' };
        });
      await service.syncAllRosters();
      expect(spy.mock.calls.map(([x]) => x.id)).toEqual([a.id, b.id]);
      expect(spy.mock.calls[1][0].khourySectionGroupId).toBe(
        'sg_120271000000000099',
      );
    });

    it('logs one string and resolves when the lock call rejects', async () => {
      await link(1);
      redis.withLock.mockRejectedValue(new Error('redis down'));
      const spy = jest.spyOn(service, 'syncRoster');
      await expect(service.syncAllRosters()).resolves.toBeUndefined();
      expect(error).toHaveBeenCalledTimes(1);
      expect(error.mock.calls[0]).toHaveLength(1);
      expect(error.mock.calls[0][0]).toContain('redis down');
      expect(spy).not.toHaveBeenCalled();
    });

    it('does nothing when the lock is held elsewhere', async () => {
      await link(1);
      redis.withLock.mockResolvedValue(false);
      const spy = jest.spyOn(service, 'syncRoster');
      await service.syncAllRosters();
      expect(redis.withLock).toHaveBeenCalledWith(
        'locks:syncAllRosters',
        expect.any(Number),
        expect.any(Function),
      );
      expect(spy).not.toHaveBeenCalled();
    });
  });

  it('an unknown KHOURY_SEMESTER fails the whole sync and keeps stored groups', async () => {
    const config = (service as any).config;
    const get = config.get.bind(config);
    const synced = async (u: UserModel) =>
      (await UserModel.findOneByOrFail({ id: u.id })).lastKhourySyncAt;
    // NOTE: 20 is not a term code we map, though Khoury Admin might answer it with an empty list
    jest
      .spyOn(config, 'get')
      .mockImplementation((k: string) =>
        k === 'KHOURY_SEMESTER' ? '202720' : get(k),
      );

    const none = await UserFactory.create({
      nuid: NUID,
      email: 'n@northeastern.edu',
    });
    await service.syncIfDue(none);
    expect(Date.now() - (await synced(none)).getTime()).toBeGreaterThan(
      23 * 3600_000,
    );

    const prof = await UserFactory.create({
      nuid: '001234568',
      email: 'p@northeastern.edu',
    });
    const stored = [{ id: 'sg_1', name: 'CS 1', crns: [11], semester: sem }];
    await ProfSectionGroupsFactory.create({ prof, sectionGroups: stored });
    await service.syncIfDue(prof);
    expect(
      (await ProfSectionGroupsModel.findOneBy({ profId: prof.id }))
        .sectionGroups,
    ).toEqual(stored);
    expect(Date.now() - (await synced(prof)).getTime()).toBeGreaterThan(
      23 * 3600_000,
    );
    expect(client.getSectionGroups).not.toHaveBeenCalled();
    expect(client.getCourses).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      expect.stringMatching(/Invalid Khoury semester code/),
    );
  });
});
