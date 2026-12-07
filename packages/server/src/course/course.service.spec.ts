import { TestingModule, Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import {
  UserFactory,
  UserCourseFactory,
  CourseFactory,
} from '../../test/util/factories';
import { TestTypeOrmModule, TestConfigModule } from '../../test/util/testUtils';
import { CourseService } from './course.service';
import { UserModel } from 'profile/user.entity';
import { CourseModel } from './course.entity';
import { ERROR_MESSAGES, Role, UserPartial } from '@koh/common';
import { LoginCourseService } from 'login/login-course.service';
import { ProfileService } from '../profile/profile.service';
import {
  KhouryAdminSyncService,
  lockMembership,
} from '../khoury-admin/khoury-admin-sync.service';
import { ProfSectionGroupsModel } from 'login/prof-section-groups.entity';
import { UserCourseModel } from 'profile/user-course.entity';
import { SemesterFactory } from '../../test/util/factories';

describe('CourseService', () => {
  let service: CourseService;

  let conn: DataSource;
  const syncRoster = jest.fn();

  beforeAll(async () => {
    const module: TestingModule = await Test.createTestingModule({
      imports: [TestTypeOrmModule, TestConfigModule],
      providers: [
        CourseService,
        LoginCourseService,
        ProfileService,
        { provide: KhouryAdminSyncService, useValue: { syncRoster } },
      ],
    }).compile();

    service = module.get<CourseService>(CourseService);
    conn = module.get<DataSource>(DataSource);
  });

  afterAll(async () => {
    await conn.destroy();
  });

  beforeEach(async () => {
    await conn.synchronize(true);
    syncRoster.mockReset();
    syncRoster.mockResolvedValue({ status: 'updated' });
  });

  describe('registerCourses', () => {
    const register = async (id?: string) => {
      const prof = await UserFactory.create();
      await SemesterFactory.create({ season: 'Fall', year: 2026 });
      await ProfSectionGroupsModel.create({
        profId: prof.id,
        sectionGroups: [
          { id, crns: [10234], semester: '202710', name: 'CS 2500 Fundies 1' },
        ],
      }).save();
      await service.registerCourses(
        [
          {
            sectionGroupName: 'CS 2500 Fundies 1',
            name: 'Fundies 1',
            coordinator_email: 'c@northeastern.edu',
            iCalURL: 'https://example.com/a.ics',
            timezone: 'America/New_York',
          },
        ],
        prof.id,
      );
      return prof;
    };

    it('copies the section group id onto the course and syncs after the professor row exists', async () => {
      let rowsAtSync: number;
      syncRoster.mockImplementation(async (c: CourseModel) => {
        rowsAtSync = await UserCourseModel.countBy({ courseId: c.id });
        return { status: 'updated' };
      });
      const prof = await register('sg_120271000000000001');
      const course = await CourseModel.findOneByOrFail({});
      expect(course.khourySectionGroupId).toBe('sg_120271000000000001');
      expect(syncRoster).toHaveBeenCalledTimes(1);
      expect(syncRoster.mock.calls[0][0].id).toBe(course.id);
      expect(rowsAtSync).toBe(1);
      expect(
        await UserCourseModel.countBy({ courseId: course.id, userId: prof.id }),
      ).toBe(1);
    });

    it('stores null when the group has no id', async () => {
      await register(undefined);
      expect((await CourseModel.findOneByOrFail({})).khourySectionGroupId).toBe(
        null,
      );
    });

    it.each([
      [
        'a rejection',
        () =>
          syncRoster.mockRejectedValue(
            Object.assign(new Error('boom'), {
              query: 'SELECT secret',
              parameters: ['000000004'],
            }),
          ),
        /course \d+: .*boom/,
      ],
      [
        'a non-updated result',
        () =>
          syncRoster.mockResolvedValue({ status: 'failed', message: 'nope' }),
        /course \d+: failed: nope/,
      ],
    ])(
      'logs %s as one string, never an error object',
      async (_n, arrange, re) => {
        const spy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => undefined);
        try {
          arrange();
          await register('sg_120271000000000001');
          const calls = spy.mock.calls.filter((c) =>
            String(c[0]).startsWith('Roster sync'),
          );
          expect(calls).toHaveLength(1);
          expect(calls[0]).toHaveLength(1);
          expect(typeof calls[0][0]).toBe('string');
          expect(calls[0][0]).toMatch(re);
          expect(calls[0][0]).not.toContain('SELECT secret');
          expect(calls[0][0]).not.toContain('000000004');
        } finally {
          spy.mockRestore();
        }
      },
    );

    it('rejects a second course on the same section group id with courseAlreadyRegistered', async () => {
      const prof = await register('sg_120271000000000001');
      await CourseModel.createQueryBuilder()
        .update()
        .set({ sectionGroupName: 'other' })
        .execute();
      await expect(
        service.registerCourses(
          [
            {
              sectionGroupName: 'CS 2500 Fundies 1',
              name: 'F',
              coordinator_email: 'c@northeastern.edu',
              iCalURL: 'https://example.com/a.ics',
              timezone: 'America/New_York',
            },
          ],
          prof.id,
        ),
      ).rejects.toThrow(
        ERROR_MESSAGES.courseController.courseAlreadyRegistered,
      );
    });

    it('still pulls the roster of courses created before a later one fails', async () => {
      const prof = await register('sg_120271000000000001');
      await CourseModel.createQueryBuilder()
        .update()
        .set({ sectionGroupName: 'other' })
        .execute();
      syncRoster.mockClear();
      const good = await CourseModel.findOneByOrFail({});
      await SemesterFactory.create({ season: 'Spring', year: 2027 });
      await ProfSectionGroupsModel.createQueryBuilder()
        .update()
        .set({
          sectionGroups: [
            { id: 'sg_2', crns: [2], semester: '202730', name: 'Good' },
            {
              id: good.khourySectionGroupId,
              crns: [3],
              semester: '202710',
              name: 'Dup',
            },
          ],
        })
        .execute();
      const params = (n: string) => ({
        sectionGroupName: n,
        name: n,
        coordinator_email: 'c@northeastern.edu',
        iCalURL: 'https://example.com/a.ics',
        timezone: 'America/New_York',
      });
      await expect(
        service.registerCourses([params('Good'), params('Dup')], prof.id),
      ).rejects.toThrow(
        ERROR_MESSAGES.courseController.courseAlreadyRegistered,
      );
      expect(syncRoster).toHaveBeenCalledTimes(1);
      expect(syncRoster.mock.calls[0][0].khourySectionGroupId).toBe('sg_2');
    });

    it('creates the professor row under the membership lock (no duplicate from a concurrent writer)', async () => {
      const prof = await UserFactory.create();
      await SemesterFactory.create({ season: 'Fall', year: 2026 });
      await ProfSectionGroupsModel.create({
        profId: prof.id,
        sectionGroups: [
          {
            id: 'sg_1',
            crns: [1],
            semester: '202710',
            name: 'CS 2500 Fundies 1',
          },
        ],
      }).save();
      // NOTE: course id 1 is safe because synchronize(true) in beforeEach resets sequences
      let registered: Promise<void>;
      await conn.transaction(async (m) => {
        await lockMembership(m, prof.id, 1);
        registered = service.registerCourses(
          [
            {
              sectionGroupName: 'CS 2500 Fundies 1',
              name: 'F',
              coordinator_email: 'c@northeastern.edu',
              iCalURL: 'https://example.com/a.ics',
              timezone: 'America/New_York',
            },
          ],
          prof.id,
        );
        // NOTE: wait until registration is blocked on the lock
        for (let i = 0; i < 40; i++) {
          const [{ n }] = await m.query(
            `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`,
          );
          if (n > 0) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        await m.save(
          m.create(UserCourseModel, {
            userId: prof.id,
            courseId: 1,
            role: Role.PROFESSOR,
          }),
        );
      });
      await registered;
      expect(await UserCourseModel.countBy({ userId: prof.id })).toBe(1);
    });

    it('still registers when syncRoster rejects', async () => {
      syncRoster.mockRejectedValue(new Error('boom'));
      const prof = await register('sg_120271000000000001');
      expect(await UserCourseModel.countBy({ userId: prof.id })).toBe(1);
    });
  });

  describe('getUserInfo', () => {
    let profDanish: UserModel;
    let profIris: UserModel;
    let vera: UserModel;
    let tingwei: UserModel;
    let neel: UserModel;
    let sumit: UserModel;
    let angela: UserModel;
    let fundies1: CourseModel;
    let algo: CourseModel;
    // param defaults
    let page = 1;
    let pageSize = 10;
    let search = '';
    beforeEach(async () => {
      // Initialize courses
      fundies1 = await CourseFactory.create({
        name: 'Fundies 1',
      });
      algo = await CourseFactory.create({
        name: 'Algo',
      });
      // Initialize Danish as professor in both courses
      profDanish = await UserFactory.create({
        firstName: 'Danish',
        lastName: 'Farooq',
        email: 'dfarooq@northeastern.edu',
      });
      await UserCourseFactory.create({
        user: profDanish,
        course: fundies1,
        role: Role.PROFESSOR,
      });
      await UserCourseFactory.create({
        user: profDanish,
        course: algo,
        role: Role.PROFESSOR,
      });
      // Initialize Iris as professor in only fundies
      profIris = await UserFactory.create({
        firstName: 'Iris',
        lastName: 'Liu',
        email: 'iliu@northeastern.edu',
      });
      await UserCourseFactory.create({
        user: profIris,
        course: fundies1,
        role: Role.PROFESSOR,
      });
      // Initialize Vera as TA in both courses
      vera = await UserFactory.create({
        firstName: 'Vera',
        lastName: 'Kong',
        email: 'vkong@northeastern.edu',
      });
      await UserCourseFactory.create({
        user: vera,
        course: fundies1,
        role: Role.TA,
      });
      await UserCourseFactory.create({
        user: vera,
        course: algo,
        role: Role.TA,
      });
      // Initialize Tingwei as TA in fundies and student in algo
      tingwei = await UserFactory.create({
        firstName: 'Tingwei',
        lastName: 'Shi',
        email: 'tshi@northeastern.edu',
        photoURL:
          'https://files.slack.com/files-pri/TE565NU79-F02K81U7S13/image_from_ios.jpg',
      });
      await UserCourseFactory.create({
        user: tingwei,
        course: fundies1,
        role: Role.TA,
      });
      await UserCourseFactory.create({
        user: tingwei,
        course: algo,
        role: Role.STUDENT,
      });
      // Initialize Neel as TA in fundies and not in algo
      neel = await UserFactory.create({
        firstName: 'Neel',
        lastName: 'Bhalla',
        email: 'nbhalla@northeastern.edu',
      });
      await UserCourseFactory.create({
        user: neel,
        course: fundies1,
        role: Role.TA,
      });
      // Initialize Sumit as student in both
      sumit = await UserFactory.create({
        firstName: 'Sumit',
        lastName: 'De',
        email: 'sde@northeastern.edu',
      });
      await UserCourseFactory.create({
        user: sumit,
        course: fundies1,
        role: Role.STUDENT,
      });
      await UserCourseFactory.create({
        user: sumit,
        course: algo,
        role: Role.STUDENT,
      });
      // Initialize Angela as student in only fundies
      angela = await UserFactory.create({
        firstName: 'Angela',
        lastName: 'Zheng',
        email: 'azheng@northeastern.edu',
      });
      await UserCourseFactory.create({
        user: angela,
        course: fundies1,
        role: Role.STUDENT,
      });
    });

    /*
        Fundies:
          profs - danish, iris
          tas - vera, tingwei, neel
          students - sumit, angela

        Algo:
          profs - danish
          tas - vera
          students - sumit, tingwei
    */

    it('returns nothing for a non-existing course id', async () => {
      const courseId = 3;
      const resp = await service.getUserInfo(courseId, page, pageSize);
      expect(resp.users).toEqual([]);
    });

    it('returns everyone for fundies, no role, no search term', async () => {
      const courseId = 1;
      const resp = await service.getUserInfo(courseId, page, pageSize);
      expect(resp.users.map((info) => info.name)).toEqual([
        'Angela Zheng',
        'Danish Farooq',
        'Iris Liu',
        'Neel Bhalla',
        'Sumit De',
        'Tingwei Shi',
        'Vera Kong',
      ]);
    });

    it('returns all professors for fundies', async () => {
      const courseId = 1;
      const role = Role.PROFESSOR;
      const resp = await service.getUserInfo(
        courseId,
        page,
        pageSize,
        search,
        role,
      );
      expect(resp.users.map((info) => info.name)).toEqual([
        'Danish Farooq',
        'Iris Liu',
      ]);
    });

    it('returns all tas for fundies', async () => {
      const courseId = 1;
      const role = Role.TA;
      const resp = await service.getUserInfo(
        courseId,
        page,
        pageSize,
        search,
        role,
      );
      expect(resp.users.map((info) => info.name)).toEqual([
        'Neel Bhalla',
        'Tingwei Shi',
        'Vera Kong',
      ]);
    });

    it('returns all students for fundies', async () => {
      const courseId = 1;
      const role = Role.STUDENT;
      const resp = await service.getUserInfo(
        courseId,
        page,
        pageSize,
        search,
        role,
      );
      expect(resp.users.map((info) => info.name)).toEqual([
        'Angela Zheng',
        'Sumit De',
      ]);
    });

    it('returns all professors for algo', async () => {
      const courseId = 2;
      const role = Role.PROFESSOR;
      const resp = await service.getUserInfo(
        courseId,
        page,
        pageSize,
        search,
        role,
      );
      expect(resp.users.map((info) => info.name)).toEqual(['Danish Farooq']);
    });

    it('returns all tas for algo', async () => {
      const courseId = 2;
      const role = Role.TA;
      const resp = await service.getUserInfo(
        courseId,
        page,
        pageSize,
        search,
        role,
      );
      expect(resp.users.map((info) => info.name)).toEqual(['Vera Kong']);
    });

    it('returns all students for algo', async () => {
      const courseId = 2;
      const role = Role.STUDENT;
      const resp = await service.getUserInfo(
        courseId,
        page,
        pageSize,
        search,
        role,
      );
      expect(resp.users.map((info) => info.name)).toEqual([
        'Sumit De',
        'Tingwei Shi',
      ]);
    });

    it('returns name, email, and photoURL for user', async () => {
      const courseId = 1;
      search = 'tingwei';
      const user = (await service.getUserInfo(courseId, page, pageSize, search))
        .users[0] as UserPartial;
      expect(user.name).toEqual('Tingwei Shi');
      expect(user.email).toEqual('tshi@northeastern.edu');
      expect(user.photoURL).toEqual(
        'https://files.slack.com/files-pri/TE565NU79-F02K81U7S13/image_from_ios.jpg',
      );
    });

    it('returns danish when search term is danish', async () => {
      const courseId = 1;
      const role = Role.PROFESSOR;
      search = 'danish';
      const user = (
        await await service.getUserInfo(courseId, page, pageSize, search, role)
      ).users[0] as UserPartial;
      expect(user.name).toEqual('Danish Farooq');
    });

    it('returns danish when search term is farooq', async () => {
      const courseId = 1;
      const role = Role.PROFESSOR;
      search = 'farooq';
      const user = (
        await await service.getUserInfo(courseId, page, pageSize, search, role)
      ).users[0] as UserPartial;
      expect(user.name).toEqual('Danish Farooq');
    });

    it('returns danish when search term is the whole name', async () => {
      const courseId = 1;
      const role = Role.PROFESSOR;
      search = 'Danish Farooq';
      const user = (
        await service.getUserInfo(courseId, page, pageSize, search, role)
      ).users[0] as UserPartial;
      expect(user.name).toEqual('Danish Farooq');
    });

    it('returns danish and sumit when search term is d', async () => {
      const courseId = 1;
      search = 'd';
      const resp = await service.getUserInfo(courseId, page, pageSize, search);
      expect(resp.users.map((info) => info.name)).toEqual([
        'Danish Farooq',
        'Sumit De',
      ]);
    });

    it('returns first three users for fundies when page size is 3', async () => {
      const courseId = 1;
      pageSize = 3;
      const resp = await service.getUserInfo(courseId, page, pageSize);
      expect(resp.users.map((info) => info.name)).toEqual([
        'Angela Zheng',
        'Danish Farooq',
        'Iris Liu',
      ]);
    });

    it('returns second three users for fundies when page size is 3 and page is 2', async () => {
      const courseId = 1;
      pageSize = 3;
      page = 2;
      const resp = await service.getUserInfo(courseId, page, pageSize);
      expect(resp.users.map((info) => info.name)).toEqual([
        'Neel Bhalla',
        'Sumit De',
        'Tingwei Shi',
      ]);
    });

    it('returns last user for fundies when page size is 3 and page is 3', async () => {
      const courseId = 1;
      pageSize = 3;
      page = 3;
      const resp = await service.getUserInfo(courseId, page, pageSize);
      expect(resp.users.map((info) => info.name)).toEqual(['Vera Kong']);
    });

    it('returns no users for fundies when page size is 3 and page is out of bounds', async () => {
      const courseId = 1;
      pageSize = 3;
      page = 4;
      const resp = await service.getUserInfo(courseId, page, pageSize);
      expect(resp.users.map((info) => info.name)).toEqual([]);
    });
  });
});
