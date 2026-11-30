import { Role } from '@koh/common';
import { QuestionModel } from '../../server/src/question/question.entity';
import { SeedModule } from '../../server/src/seed/seed.module';
import { SEED_KEYCLOAK_SUBS } from '../../server/src/seed/seed.controller';
import { UserModel } from '../../server/src/profile/user.entity';
import { CourseFactory, QuestionFactory, QueueFactory } from './util/factories';
import { CourseModel } from '../../server/src/course/course.entity';
import { CourseSectionMappingModel } from '../../server/src/login/course-section-mapping.entity';
import { LoginCourseService } from '../../server/src/login/login-course.service';
import { ProfSectionGroupsModel } from '../../server/src/login/prof-section-groups.entity';
import { ProfileService } from '../../server/src/profile/profile.service';
import { readFileSync } from 'fs';
import * as path from 'path';
import { setupIntegrationTest } from './util/testUtils';
import { Server } from 'http';
import { AddressInfo } from 'net';
import { KhouryAdminSyncService } from '../../server/src/khoury-admin/khoury-admin-sync.service';
import { UserCourseModel } from '../../server/src/profile/user-course.entity';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createStubServer } = require('../khoury-admin-stub/server');

describe('Seed Integration', () => {
  const supertest = setupIntegrationTest(SeedModule);
  it('GET /seeds/delete', async () => {
    const course = await CourseFactory.create({});

    const queue = await QueueFactory.create({
      room: 'WHV 101',
      course: course,
    });

    await QuestionFactory.create({ queue: queue });
    await QuestionFactory.create({ queue: queue });
    await QuestionFactory.create({ queue: queue });

    const response = await supertest().get('/seeds/delete').expect(200);

    expect(response.text).toBe('Data successfully reset');
  });

  it('GET /seeds/create', async () => {
    await CourseFactory.create();
    const response = await supertest().get('/seeds/create').expect(200);

    expect(response.text).toBe('Data successfully seeded');

    const numQuestions = await QuestionModel.count();
    expect(numQuestions).toBe(4);
  });

  it('GET /seeds/create gives seeded users their fake Keycloak IDs', async () => {
    await supertest().get('/seeds/create').expect(200);

    for (const sub of Object.values(SEED_KEYCLOAK_SUBS)) {
      expect(await UserModel.count({ where: { keycloakSub: sub } })).toBe(1);
    }
    const ta = await UserModel.findOneOrFail({
      where: { keycloakSub: SEED_KEYCLOAK_SUBS.TA_1 },
      relations: ['courses'],
    });
    expect(ta.email).toBe('stenzel.w@northeastern.edu');
    expect(ta.courses.map((c) => c.role)).toEqual([Role.TA]);
  });

  it('GET /seeds/create links CS 2500 to the stub section group for KHOURY_SEMESTER', async () => {
    await supertest().get('/seeds/create').expect(200);

    const course = await CourseModel.findOneOrFail({
      where: { name: 'CS 2500' },
      relations: ['semester'],
    });
    expect(course.semester).toMatchObject({ season: 'Fall', year: 2026 });
    expect(course.khourySectionGroupId).toBe('sg_120271000000000001');
    expect(course.sectionGroupName).toBe('CS 2500 Fundies 1');
    const crns = await CourseSectionMappingModel.find({
      where: { courseId: course.id },
    });
    expect(crns.map((m) => m.crn).sort((a, b) => a - b)).toEqual([
      10234, 10235,
    ]);

    const dataSource = CourseModel.getRepository().manager.connection;
    const loginCourse = new LoginCourseService(dataSource);
    expect((await loginCourse.courseCRNToCourse(10234, '202710'))?.id).toBe(
      course.id,
    );

    // NOTE: what endpoint A saves for li.edwa at sign-in, from the stub's data
    const instructor = JSON.parse(
      readFileSync(
        path.join(
          __dirname,
          '../khoury-admin-stub/data/202710/instructors/li.edwa@northeastern.edu.json',
        ),
        'utf8',
      ),
    );
    const prof = await UserModel.findOneOrFail({
      where: { email: 'li.edwa@northeastern.edu' },
    });
    await ProfSectionGroupsModel.save({
      profId: prof.id,
      sectionGroups: instructor.section_groups.map((g) => ({
        ...g,
        semester: instructor.semester,
      })),
    });
    const pending = await new ProfileService(
      dataSource,
      loginCourse,
    ).getPendingCourses(prof.id);
    expect(pending.map((c) => c.name).sort()).toEqual([
      'CS 1800 London',
      'CS 3500 OOD',
    ]);
  });

  it('GET /seeds/createUser', async () => {
    const res = await supertest()
      .post('/seeds/createUser')
      .send({ role: Role.TA });
    expect(res.body).toMatchObject({
      courseId: 1,
      id: 1,
      role: 'ta',
      user: {
        defaultMessage: null,
        desktopNotifsEnabled: false,
        email: 'user@neu.edu',
        id: 1,
        includeDefaultMessage: true,
        photoURL: null,
      },
      userId: 1,
    });
  });

  it('POST /seeds/createUser with a Keycloak user', async () => {
    const user = {
      keycloakSub: '2a99da1b-bc99-47fd-ad46-280fba3941a3',
      email: 'Rivera.Jo@northeastern.edu',
      firstName: 'Jordan',
      lastName: 'Rivera',
      nuid: '000000001',
    };
    const res = await supertest()
      .post('/seeds/createUser')
      .send({ role: Role.STUDENT, user })
      .expect(201);
    expect(
      await UserModel.findOneOrFail({ where: { id: res.body.userId } }),
    ).toMatchObject({ ...user, email: 'rivera.jo@northeastern.edu' });

    // The same Keycloak user again is the same app user, in another course
    const again = await supertest()
      .post('/seeds/createUser')
      .send({ role: Role.TA, user })
      .expect(201);
    expect(again.body.userId).toBe(res.body.userId);
    expect(await UserModel.count()).toBe(1);
  });

  it('GET /seeds/createQueue', async () => {
    await CourseFactory.create({ name: 'CS 1800' });
    const res = await supertest()
      .post('/seeds/createQueue')
      .send({ courseId: 1 });
    expect(res.body).toMatchObject({
      courseId: 1,
      id: 1,
      notes: null,
      room: 'Online',
    });
  });

  it('GET /seeds/createQuestion', async () => {
    const res = await supertest().post('/seeds/createQuestion');
    expect(res.body).toMatchObject({
      closedAt: null,
      creatorId: 1,
      helpedAt: null,
      id: 1,
      location: null,
      questionType: 'Other',
      queueId: 1,
      status: 'Queued',
      taHelpedId: null,
      text: 'question description',
    });
  });

  it('POST /seeds/createQueueWithoutOfficeHour', async () => {
    await CourseFactory.create({ name: 'CS 2500 ' });
    const res = await supertest()
      .post('/seeds/createQueueWithoutOfficeHour')
      .send({ courseId: 1 });
    expect(res.body).toMatchObject({
      courseId: 1,
      id: 1,
      notes: null,
      room: 'Online',
    });
  });
});

// NOTE: the real syncRoster (the shared test setup mocks it) against the stub's roster for the seeded course
describe('Seed Integration: Refresh roster on the seeded course (stub)', () => {
  let sync: KhouryAdminSyncService;
  const supertest = setupIntegrationTest(SeedModule, (t) =>
    t.overrideProvider(KhouryAdminSyncService).useClass(
      class extends KhouryAdminSyncService {
        syncIfDue = () => Promise.resolve();
        // NOTE: field initializers run in the constructor, so this captures the instance Nest builds
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        capture = (sync = this);
      },
    ),
  );
  let stub: Server;
  beforeAll(async () => {
    stub = createStubServer(
      path.join(__dirname, '../khoury-admin-stub/data'),
      {},
    );
    await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
    process.env.KHOURY_ADMIN_URL = `http://127.0.0.1:${
      (stub.address() as AddressInfo).port
    }`;
  });
  afterAll(async () => {
    await new Promise((r) => stub.close(r));
  });

  it('keeps every seeded membership', async () => {
    await supertest().get('/seeds/create').expect(200);
    const course = await CourseModel.findOneByOrFail({ name: 'CS 2500' });
    const rows = async () =>
      (
        await UserCourseModel.find({
          where: { courseId: course.id },
          relations: ['user'],
        })
      )
        .map((uc) => `${uc.user.email} ${uc.role}`)
        .sort();
    const before = await rows();
    expect(before).toHaveLength(5);

    const res = await sync.syncRoster(course);
    expect(['skipped', 'failed']).not.toContain(res.status);
    expect(await rows()).toEqual(before);
  });
});
