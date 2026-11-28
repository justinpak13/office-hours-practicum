import { Role } from '@koh/common';
import { Test } from '@nestjs/testing';
import { Server } from 'http';
import { AddressInfo } from 'net';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { CourseModel } from '../src/course/course.entity';
import { KhouryAdminModule } from '../src/khoury-admin/khoury-admin.module';
import { RedisModule } from '../src/redis/redis.module';
import { KhouryAdminSyncService } from '../src/khoury-admin/khoury-admin-sync.service';
import { CourseSectionMappingModel } from '../src/login/course-section-mapping.entity';
import { UserCourseModel } from '../src/profile/user-course.entity';
import { UserModel } from '../src/profile/user.entity';
import { CourseFactory, UserFactory } from './util/factories';
import { TestConfigModule, TestTypeOrmModule } from './util/testUtils';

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
