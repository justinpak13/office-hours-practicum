import { Role } from '@koh/common';
import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Server } from 'http';
import { AddressInfo } from 'net';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { CourseModel } from '../src/course/course.entity';
import { KhouryAdminModule } from '../src/khoury-admin/khoury-admin.module';
import { RedisModule, RedisService } from '../src/redis/redis.module';
import { KhouryAdminSyncService } from '../src/khoury-admin/khoury-admin-sync.service';
import { KhouryAdminClient } from '../src/khoury-admin/khoury-admin.client';
import { LoginCourseService } from '../src/login/login-course.service';
import { CourseSectionMappingModel } from '../src/login/course-section-mapping.entity';
import { UserCourseModel } from '../src/profile/user-course.entity';
import { UserModel } from '../src/profile/user.entity';
import {
  CourseFactory,
  UserCourseFactory,
  UserFactory,
} from './util/factories';
import { CourseModule } from '../src/course/course.module';
import { ProfSectionGroupsModel } from '../src/login/prof-section-groups.entity';
import { SemesterFactory } from './util/factories';
import {
  setupIntegrationTest,
  TestConfigModule,
  TestTypeOrmModule,
} from './util/testUtils';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { createStubServer } = require('../khoury-admin-stub/server');
const dataDir = path.join(__dirname, '../khoury-admin-stub/data');

// NOTE: the real client and sync service against the dev stub serving T20's data
describe('Khoury Admin roster sync (stub)', () => {
  let service: KhouryAdminSyncService;
  let conn: DataSource;
  let stub: Server | undefined;

  const startStub = async (opts: Record<string, string> = {}) => {
    await new Promise((r) => (stub ? stub.close(r) : r(undefined)));
    stub = createStubServer(dataDir, opts);
    await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
    process.env.KHOURY_ADMIN_URL = `http://127.0.0.1:${
      (stub.address() as AddressInfo).port
    }`;
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        KhouryAdminModule,
        RedisModule,
        TestTypeOrmModule,
        TestConfigModule,
      ],
    }).compile();
    service = module.get(KhouryAdminSyncService);
    conn = module.get(DataSource);
  });
  afterAll(async () => {
    await new Promise((r) => (stub ? stub.close(r) : r(undefined)));
    await conn.destroy();
  });
  beforeEach(() => conn.synchronize(true));

  it('applies the CS 2500 roster, then the -updated one removes the dropped student and adds the new one', async () => {
    const course = await CourseFactory.create({
      khourySectionGroupId: 'sg_120271000000000001',
    });
    const kc = (email: string, nuid: string) =>
      UserFactory.create({ email, nuid, keycloakSub: `sub-${nuid}` });
    const li = await kc('li.edwa@northeastern.edu', '000000008');
    const stenzel = await kc('stenzel.w@northeastern.edu', '000000006');
    const chu = await kc('chu.daj@northeastern.edu', '000000007');
    const takayama = await kc('takayama.a@northeastern.edu', '000000005');
    const lee = await kc('m.lee@northeastern.edu', '000000003');
    // NOTE: a legacy row (no keycloakSub, no NUID) is matched by email
    const liu = await UserFactory.create({ email: 'Liu.Sta@northeastern.edu' });
    const users = await UserModel.count();

    const sync = async () =>
      service.syncRoster(await CourseModel.findOneBy({ id: course.id }));
    const rows = async () =>
      (
        await UserCourseModel.find({
          where: { courseId: course.id },
          order: { userId: 'ASC' },
        })
      ).map((r) => [r.userId, r.role]);
    const crns = async () =>
      (
        await CourseSectionMappingModel.find({
          where: { courseId: course.id },
          order: { crn: 'ASC' },
        })
      ).map((m) => m.crn);

    await startStub();
    expect((await sync()).status).toBe('updated');
    expect(await rows()).toEqual([
      [li.id, Role.PROFESSOR],
      [stenzel.id, Role.TA],
      [chu.id, Role.TA],
      [takayama.id, Role.STUDENT],
      [liu.id, Role.STUDENT],
    ]);
    expect(await crns()).toEqual([10234, 10235]);
    // NOTE: same roster again: unchanged
    expect((await sync()).status).toBe('unchanged');

    await startStub({ rosterSuffix: '-updated' });
    expect((await sync()).status).toBe('updated');
    expect(await rows()).toEqual([
      [li.id, Role.PROFESSOR],
      [stenzel.id, Role.TA],
      [chu.id, Role.TA],
      [lee.id, Role.STUDENT],
      [liu.id, Role.STUDENT],
    ]);
    expect(await crns()).toEqual([10234, 10235]);
    expect(await UserModel.count()).toBe(users);
  });

  it('a 404 from the stub keeps the current roster', async () => {
    const course = await CourseFactory.create({
      khourySectionGroupId: 'sg_220271000350000001', // moved group, no roster file
    });
    const u = await UserFactory.create({ nuid: '000000003' });
    await UserCourseModel.create({
      userId: u.id,
      courseId: course.id,
      role: Role.STUDENT,
    }).save();
    await startStub();
    expect(await service.syncRoster(course)).toEqual({
      status: 'failed',
      message: "Couldn't reach Khoury Admin, kept the current roster",
    });
    expect(await UserCourseModel.count()).toBe(1);
  });
});

// NOTE: registration with the real sync service (the shared test setup mocks it) against the stub
describe('POST /courses/register_courses with roster pull (stub)', () => {
  const supertest = setupIntegrationTest(CourseModule, (t) =>
    t.overrideProvider(KhouryAdminSyncService).useClass(
      // NOTE: sign-in sync stays a no-op; only syncRoster is real
      class extends KhouryAdminSyncService {
        syncIfDue = () => Promise.resolve();
      },
    ),
  );
  let stub: Server;

  beforeAll(async () => {
    stub = createStubServer(dataDir, {});
    await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
    process.env.KHOURY_ADMIN_URL = `http://127.0.0.1:${
      (stub.address() as AddressInfo).port
    }`;
  });
  afterAll(async () => {
    await new Promise((r) => stub.close(r));
  });

  it('gives the professor exactly one membership and enrolls the existing student', async () => {
    const li = await UserFactory.create({
      email: 'li.edwa@northeastern.edu',
      nuid: '000000008',
      keycloakSub: 'sub-li',
    });
    const liu = await UserFactory.create({
      email: 'liu.sta@northeastern.edu',
      nuid: '000000004',
      keycloakSub: 'sub-liu',
    });
    await SemesterFactory.create({ season: 'Fall', year: 2026 });
    await ProfSectionGroupsModel.create({
      profId: li.id,
      sectionGroups: [
        {
          id: 'sg_120271000000000001',
          name: 'CS 2500 Fundies 1',
          semester: '202710',
          crns: [10234, 10235],
        },
      ],
    }).save();

    await supertest({ userId: li.id })
      .post('/courses/register_courses')
      .send([
        {
          sectionGroupName: 'CS 2500 Fundies 1',
          name: 'CS 2500 Fundies 1',
          iCalURL: 'https://example.com/a.ics',
          coordinator_email: 'li.edwa@northeastern.edu',
          timezone: 'America/New_York',
        },
      ])
      .expect(201);

    const course = await CourseModel.findOneByOrFail({
      khourySectionGroupId: 'sg_120271000000000001',
    });
    expect(
      await UserCourseModel.countBy({ courseId: course.id, userId: li.id }),
    ).toBe(1);
    expect(
      (
        await UserCourseModel.findOneByOrFail({
          courseId: course.id,
          userId: liu.id,
        })
      ).role,
    ).toBe(Role.STUDENT);
  });
});

// NOTE: the real sync service behind the T16 route; only the login-time syncIfDue stays stubbed
describe('POST /courses/:id/refresh_roster (stub)', () => {
  let refreshSync: KhouryAdminSyncService;
  let redis: RedisService;
  const supertest = setupIntegrationTest(CourseModule, (t) =>
    t.overrideProvider(KhouryAdminSyncService).useFactory({
      factory: (
        ...deps: ConstructorParameters<typeof KhouryAdminSyncService>
      ) => {
        refreshSync = new KhouryAdminSyncService(...deps);
        redis = deps[4];
        refreshSync.syncIfDue = () => Promise.resolve();
        return refreshSync;
      },
      inject: [
        KhouryAdminClient,
        ConfigService,
        LoginCourseService,
        DataSource,
        RedisService,
      ],
    }),
  );
  let stub: Server;

  beforeAll(async () => {
    stub = createStubServer(dataDir, {});
    await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
    process.env.KHOURY_ADMIN_URL = `http://127.0.0.1:${
      (stub.address() as AddressInfo).port
    }`;
  });
  afterAll(() => new Promise((r) => stub.close(r)));
  // NOTE: synchronize(true) resets ids, so every test's course is id 1
  beforeEach(() => refreshSync.resetRateLimit());

  const member = async (role: Role, khourySectionGroupId?: string) => {
    const course = await CourseFactory.create({ khourySectionGroupId });
    const user = await UserFactory.create({
      email: 'stenzel.w@northeastern.edu',
      nuid: '000000006',
      keycloakSub: 'sub-000000006',
    });
    await UserCourseFactory.create({ user, course, role });
    return { course, user };
  };
  const refresh = (courseId: number, userId: number) =>
    supertest({ userId }).post(`/courses/${courseId}/refresh_roster`);

  it('a TA refresh applies the roster, and a second call within 60 s is skipped', async () => {
    const { course, user } = await member(Role.TA, 'sg_120271000000000001');
    const first = await refresh(course.id, user.id).expect(201);
    expect(first.body).toEqual({
      status: 'updated',
      message: 'Roster updated',
    });
    const second = await refresh(course.id, user.id).expect(201);
    expect(second.body).toEqual({
      status: 'skipped',
      message: 'Roster was refreshed less than a minute ago',
    });
  });

  // NOTE: also fails if beforeEach stops resetting the rate limit, since this course is id 1 too
  it('a professor refresh of a linked course is updated', async () => {
    const { course, user } = await member(
      Role.PROFESSOR,
      'sg_120271000000000001',
    );
    expect((await refresh(course.id, user.id).expect(201)).body).toEqual({
      status: 'updated',
      message: 'Roster updated',
    });
  });

  it('rejects a student', async () => {
    const { course, user } = await member(
      Role.STUDENT,
      'sg_120271000000000001',
    );
    await refresh(course.id, user.id).expect(401);
  });

  it('an unlinked course fails with a message and records nothing', async () => {
    const { course, user } = await member(Role.PROFESSOR);
    const failed = {
      status: 'failed',
      message: "Course isn't linked to Khoury Admin yet",
    };
    expect((await refresh(course.id, user.id).expect(201)).body).toEqual(
      failed,
    );
    // NOTE: not skipped: the failed call didn't start the 60 s window
    expect((await refresh(course.id, user.id).expect(201)).body).toEqual(
      failed,
    );
  });

  const key = (courseId: number) => `koh:refresh:${courseId}`;
  const stamped = async (courseId: number) =>
    (await redis.getClient('db').exists(key(courseId))) === 1;
  const skipped = {
    status: 'skipped',
    message: 'Roster was refreshed less than a minute ago',
  };

  it('the stamp lives in Redis, so a stamp set by another instance gives skipped', async () => {
    const { course, user } = await member(Role.TA, 'sg_120271000000000001');
    await redis.getClient('db').set(key(course.id), '1', 'PX', 60000);
    expect((await refresh(course.id, user.id).expect(201)).body).toEqual(
      skipped,
    );
    // NOTE: and once the key is gone (expired, or deleted elsewhere) the next refresh runs and sets it again
    await redis.getClient('db').del(key(course.id));
    expect((await refresh(course.id, user.id).expect(201)).body.status).toBe(
      'updated',
    );
    expect(await stamped(course.id)).toBe(true);
  });

  it('a sync that throws clears the stamp, so an immediate retry runs', async () => {
    const { course, user } = await member(Role.TA, 'sg_120271000000000001');
    jest
      .spyOn(refreshSync, 'syncRoster')
      .mockRejectedValueOnce(new HttpException('teapot', 418));
    // NOTE: 418, not 500: the original error is rethrown after the stamp is cleared
    await refresh(course.id, user.id).expect(418);
    expect(await stamped(course.id)).toBe(false);
    expect((await refresh(course.id, user.id).expect(201)).body.status).toBe(
      'updated',
    );
  });

  it("a throw after the stamp expired and was re-set by another request leaves that request's stamp", async () => {
    const { course, user } = await member(Role.TA, 'sg_120271000000000001');
    jest.spyOn(refreshSync, 'syncRoster').mockImplementationOnce(async () => {
      // NOTE: simulates a sync running past 60 s: the stamp expired and another request set its own
      await redis.getClient('db').set(key(course.id), 'other', 'PX', 60000);
      throw new HttpException('teapot', 418);
    });
    await refresh(course.id, user.id).expect(418);
    expect(await redis.getClient('db').get(key(course.id))).toBe('other');
  });

  it('a re-link result clears the stamp', async () => {
    const { course, user } = await member(Role.TA, 'sg_120271000000000001');
    const relinked = {
      status: 'failed',
      message: 'Course was re-linked, try again',
    } as const;
    jest.spyOn(refreshSync, 'syncRoster').mockResolvedValueOnce(relinked);
    expect((await refresh(course.id, user.id).expect(201)).body).toEqual(
      relinked,
    );
    expect(await stamped(course.id)).toBe(false);
  });

  it('a Khoury Admin failure keeps the stamp', async () => {
    // NOTE: moved group, the stub has no roster for it (404)
    const { course, user } = await member(Role.TA, 'sg_220271000350000001');
    expect((await refresh(course.id, user.id).expect(201)).body).toEqual({
      status: 'failed',
      message: "Couldn't reach Khoury Admin, kept the current roster",
    });
    expect(await stamped(course.id)).toBe(true);
    expect((await refresh(course.id, user.id).expect(201)).body).toEqual(
      skipped,
    );
  });

  it('a Redis error lets the refresh run and logs once', async () => {
    const { course, user } = await member(Role.TA, 'sg_120271000000000001');
    jest
      .spyOn(redis.getClient('db'), 'set')
      .mockRejectedValueOnce(new Error('redis down'));
    const error = jest
      .spyOn((refreshSync as any).logger, 'error')
      .mockImplementation(() => undefined);
    expect((await refresh(course.id, user.id).expect(201)).body.status).toBe(
      'updated',
    );
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});
