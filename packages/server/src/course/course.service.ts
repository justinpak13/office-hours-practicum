import {
  ERROR_MESSAGES,
  TACheckinPair,
  TACheckinTimesResponse,
  RegisterCourseParams,
  Role,
  EditCourseInfoParams,
  GetCourseUserInfoResponse,
} from '@koh/common';
import {
  HttpException,
  HttpStatus,
  Injectable,
  BadRequestException,
} from '@nestjs/common';
import { partition } from 'lodash';
import { EventModel, EventType } from 'profile/event-model.entity';
import { QuestionModel } from 'question/question.entity';
import { Between, Brackets, DataSource, In } from 'typeorm';
import { UserCourseModel } from '../profile/user-course.entity';
import { SemesterModel } from 'semester/semester.entity';
import { ProfSectionGroupsModel } from 'login/prof-section-groups.entity';
import { CourseSectionMappingModel } from 'login/course-section-mapping.entity';
import { LastRegistrationModel } from 'login/last-registration-model.entity';
import { LoginCourseService } from '../login/login-course.service';
import { ProfileService } from '../profile/profile.service';
import { CourseModel } from './course.entity';
import { UserModel } from 'profile/user.entity';
import {
  KhouryAdminSyncService,
  describeError,
  lockMembership,
} from '../khoury-admin/khoury-admin-sync.service';

@Injectable()
export class CourseService {
  constructor(
    private connection: DataSource,
    private loginCourseService: LoginCourseService,
    private profileService: ProfileService,
    private khouryAdminSync: KhouryAdminSyncService,
  ) {}

  async getTACheckInCheckOutTimes(
    courseId: number,
    startDate: string,
    endDate: string,
  ): Promise<TACheckinTimesResponse> {
    const startDateAsDate = new Date(startDate);
    const endDateAsDate = new Date(endDate);
    if (startDateAsDate.getUTCDate() === endDateAsDate.getUTCDate()) {
      endDateAsDate.setUTCDate(endDateAsDate.getUTCDate() + 1);
    }

    const taEvents = await EventModel.find({
      where: {
        eventType: In([
          EventType.TA_CHECKED_IN,
          EventType.TA_CHECKED_OUT,
          EventType.TA_CHECKED_OUT_FORCED,
        ]),
        time: Between(startDateAsDate, endDateAsDate),
        courseId,
      },
      relations: ['user'],
    });

    const [checkinEvents, otherEvents] = partition(
      taEvents,
      (e) => e.eventType === EventType.TA_CHECKED_IN,
    );

    const taCheckinTimes: TACheckinPair[] = [];

    for (const checkinEvent of checkinEvents) {
      let closestEvent: EventModel = null;
      let mostRecentTime = new Date();
      const originalDate = mostRecentTime;

      for (const checkoutEvent of otherEvents) {
        if (
          checkoutEvent.userId === checkinEvent.userId &&
          checkoutEvent.time > checkinEvent.time &&
          checkoutEvent.time.getTime() - checkinEvent.time.getTime() <
            mostRecentTime.getTime() - checkinEvent.time.getTime()
        ) {
          closestEvent = checkoutEvent;
          mostRecentTime = checkoutEvent.time;
        }
      }

      const numHelped = await QuestionModel.count({
        where: {
          taHelpedId: checkinEvent.userId,
          helpedAt: Between(
            checkinEvent.time,
            closestEvent?.time || new Date(),
          ),
        },
      });

      taCheckinTimes.push({
        name: checkinEvent.user.name,
        checkinTime: checkinEvent.time,
        checkoutTime: closestEvent?.time,
        inProgress: mostRecentTime === originalDate,
        forced: closestEvent?.eventType === EventType.TA_CHECKED_OUT_FORCED,
        numHelped,
      });
    }

    return { taCheckinTimes };
  }

  async removeUserFromCourse(userCourse: UserCourseModel): Promise<void> {
    if (!userCourse) {
      throw new HttpException(
        ERROR_MESSAGES.courseController.courseNotFound,
        HttpStatus.NOT_FOUND,
      );
    }
    try {
      await UserCourseModel.remove(userCourse);
    } catch (err) {
      console.error(err);
      throw new HttpException(
        ERROR_MESSAGES.courseController.removeCourse,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async editCourse(
    courseId: number,
    coursePatch: EditCourseInfoParams,
  ): Promise<void> {
    const course = await CourseModel.findOne({ where: { id: courseId } });
    if (course === null) {
      throw new HttpException(
        ERROR_MESSAGES.courseController.courseNotFound,
        HttpStatus.NOT_FOUND,
      );
    }

    if (Object.values(coursePatch).some((x) => x === null || x === '')) {
      throw new BadRequestException(
        ERROR_MESSAGES.courseController.updateCourse,
      );
    }

    let courseCrnMaps = await CourseSectionMappingModel.find({
      where: { courseId },
    });
    for (const courseCrnMap of courseCrnMaps) {
      if (!coursePatch.crns.includes(courseCrnMap.crn)) {
        try {
          await CourseSectionMappingModel.delete({
            crn: courseCrnMap.crn,
            courseId: course.id,
          });
        } catch (err) {
          console.error(err);
          throw new HttpException(
            ERROR_MESSAGES.courseController.createCourseMappings,
            HttpStatus.INTERNAL_SERVER_ERROR,
          );
        }
      }
    }

    for (const crn of new Set(coursePatch.crns)) {
      courseCrnMaps = await CourseSectionMappingModel.find({
        where: {
          crn: crn,
        },
      });

      let courseCrnMapExists = false;

      for (const courseCrnMap of courseCrnMaps) {
        const conflictCourse = await CourseModel.findOne({
          where: { id: courseCrnMap.courseId },
        });
        if (conflictCourse && conflictCourse.semesterId === course.semesterId) {
          if (courseCrnMap.courseId !== courseId) {
            throw new BadRequestException(
              ERROR_MESSAGES.courseController.crnAlreadyRegistered(
                crn,
                courseId,
              ),
            );
          } else {
            courseCrnMapExists = true;
            break;
          }
        }
      }

      if (!courseCrnMapExists) {
        try {
          await CourseSectionMappingModel.create({
            crn: crn,
            courseId: course.id,
          }).save();
        } catch (err) {
          console.error(err);
          throw new HttpException(
            ERROR_MESSAGES.courseController.createCourseMappings,
            HttpStatus.INTERNAL_SERVER_ERROR,
          );
        }
      }
    }

    if (coursePatch.name) {
      course.name = coursePatch.name;
    }

    if (coursePatch.coordinator_email) {
      course.coordinator_email = coursePatch.coordinator_email;
    }

    if (coursePatch.icalURL) {
      course.icalURL = coursePatch.icalURL;
    }

    try {
      await course.save();
    } catch (err) {
      console.error(err);
      throw new HttpException(
        ERROR_MESSAGES.courseController.updateCourse,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async registerCourses(
    body: RegisterCourseParams[],
    userId: number,
  ): Promise<void> {
    // obtains the ProfSectionGroupsModel of the professor
    const profSectionGroups = await ProfSectionGroupsModel.findOne({
      where: { profId: userId },
    });

    const created: CourseModel[] = [];
    // NOTE: the finally block pulls rosters for courses already created even if a later iteration throws; the error still propagates
    try {
      // iterate over each section group registration
      for (const courseParams of body) {
        // finds professor's section group with matching name
        const sectionGroup = profSectionGroups?.sectionGroups.find(
          (sg) => sg.name === courseParams.sectionGroupName,
        );
        if (!sectionGroup)
          throw new BadRequestException(
            ERROR_MESSAGES.courseController.sectionGroupNotFound,
          );
        let khourySemesterParsed: ReturnType<
          LoginCourseService['parseKhourySemester']
        >;
        try {
          khourySemesterParsed = this.loginCourseService.parseKhourySemester(
            sectionGroup.semester,
          );
        } catch {
          throw new BadRequestException(
            ERROR_MESSAGES.courseController.noSemesterFound,
          );
        }
        const semester = await SemesterModel.findOne({
          where: {
            season: khourySemesterParsed.season,
            year: khourySemesterParsed.year,
          },
        });
        if (!semester)
          throw new BadRequestException(
            ERROR_MESSAGES.courseController.noSemesterFound,
          );

        // checks that course hasn't already been created
        let course = await CourseModel.findOne({
          where: {
            sectionGroupName: courseParams.sectionGroupName,
            semesterId: semester.id,
          },
        });
        if (course)
          throw new BadRequestException(
            ERROR_MESSAGES.courseController.courseAlreadyRegistered,
            courseParams.name,
          );
        // NOTE: khourySectionGroupId is unique; a second course on the same group would fail with a 23505 (500)
        if (
          sectionGroup.id &&
          (await CourseModel.findOneBy({
            khourySectionGroupId: sectionGroup.id,
          }))
        )
          throw new BadRequestException(
            ERROR_MESSAGES.courseController.courseAlreadyRegistered,
            courseParams.name,
          );

        try {
          // create the submitted course
          course = await CourseModel.create({
            name: courseParams.name,
            sectionGroupName: courseParams.sectionGroupName,
            coordinator_email: courseParams.coordinator_email,
            icalURL: courseParams.iCalURL,
            semesterId: semester.id,
            enabled: true,
            timezone: courseParams.timezone,
            khourySectionGroupId: sectionGroup.id ?? null,
          }).save();
        } catch (err) {
          // NOTE: a concurrent registration of the same section group hits the unique index on khourySectionGroupId
          if (
            err?.driverError?.code === '23505' &&
            err?.driverError?.constraint === 'UQ_facc8b86543dc446c292250928d'
          )
            throw new BadRequestException(
              ERROR_MESSAGES.courseController.courseAlreadyRegistered,
              courseParams.name,
            );
          console.error(err);
          throw new HttpException(
            ERROR_MESSAGES.courseController.createCourse,
            HttpStatus.INTERNAL_SERVER_ERROR,
          );
        }

        try {
          // create CourseSectionMappings for each crn
          for (const crn of new Set(sectionGroup.crns)) {
            await CourseSectionMappingModel.create({
              crn: crn,
              courseId: course.id,
            }).save();
          }
        } catch (err) {
          console.error(err);
          throw new HttpException(
            ERROR_MESSAGES.courseController.createCourseMappings,
            HttpStatus.INTERNAL_SERVER_ERROR,
          );
        }

        // Add UserCourse to course
        // NOTE: under the shared membership lock so a background sign-in sync can't insert a second professor row
        await this.connection.transaction(async (m) => {
          await lockMembership(m, userId, course.id);
          const existing = await m.findOneBy(UserCourseModel, {
            userId,
            courseId: course.id,
          });
          if (!existing)
            await m.save(
              m.create(UserCourseModel, {
                userId,
                courseId: course.id,
                role: Role.PROFESSOR,
              }),
            );
        });
        created.push(course);
      }
    } finally {
      // NOTE: runs after every professor row is committed, and outside any transaction holding the new course (the sync couldn't see it).
      // Awaited so the roster is there when we return, but one slow or failing call can't block or fail registration.
      const results = await Promise.allSettled(
        created.map((c) => this.khouryAdminSync.syncRoster(c)),
      );
      results.forEach((r, k) => {
        const msg =
          r.status === 'rejected'
            ? describeError(r.reason)
            : r.value?.status === 'updated' || r.value?.status === 'unchanged'
            ? null
            : `${r.value?.status}: ${r.value?.message}`;
        if (msg)
          console.error(`Roster sync for course ${created[k].id}: ${msg}`);
      });
    }

    // Skipping registration (submitting no courses) still marks this semester
    // as handled. A partial registration keeps the prompt open.
    if (
      body.length > 0 &&
      (await this.profileService.hasUnregisteredCourses(userId))
    ) {
      return;
    }

    try {
      // Update professor's last registered semester to semester model's current semester
      let profLastRegistered: LastRegistrationModel;
      profLastRegistered = await LastRegistrationModel.findOne({
        where: { profId: userId },
      });

      const lastRegisteredSemester =
        profSectionGroups?.sectionGroups[0]?.semester;

      if (profLastRegistered) {
        profLastRegistered.lastRegisteredSemester = lastRegisteredSemester;
        await profLastRegistered.save();
      } else {
        profLastRegistered = await LastRegistrationModel.create({
          profId: userId,
          lastRegisteredSemester,
        }).save();
      }
    } catch (err) {
      console.error(err);
      throw new HttpException(
        ERROR_MESSAGES.courseController.updateProfLastRegistered,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async getUserInfo(
    courseId: number,
    page: number,
    pageSize: number,
    search?: string,
    role?: Role,
  ): Promise<GetCourseUserInfoResponse> {
    const query = UserModel.createQueryBuilder('UserModel')
      .leftJoin(
        UserCourseModel,
        'UserCourseModel',
        '"UserModel".id = "UserCourseModel"."userId"',
      )
      .where('"UserCourseModel"."courseId" = :courseId', { courseId });

    // check if searching for specific role
    if (role) {
      query.andWhere('"UserCourseModel".role = :role', { role });
    }
    // check if searching for specific name
    if (search) {
      const likeSearch = `%${search.replace(' ', '')}%`.toUpperCase();
      query.andWhere(
        new Brackets((q) => {
          q.where(
            'CONCAT(UPPER("UserModel"."firstName"), UPPER("UserModel"."lastName")) like :searchString',
            {
              searchString: likeSearch,
            },
          );
        }),
      );
    }

    // run query
    const users = query.select([
      'UserModel.id',
      'UserModel.firstName',
      'UserModel.lastName',
      'UserModel.photoURL',
      'UserModel.email',
    ]);

    const total = await users.getCount();
    const usersSubset = await users
      .orderBy('UserModel.firstName')
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getMany();

    return { users: usersSubset, total };
  }
}
