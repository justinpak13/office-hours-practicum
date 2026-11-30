import { Season } from '@koh/common';
import { Injectable, ConsoleLogger } from '@nestjs/common';
import { CourseModel } from 'course/course.entity';
import { CourseSectionMappingModel } from 'login/course-section-mapping.entity';
import { SemesterModel } from 'semester/semester.entity';
import { DataSource } from 'typeorm';
import { khourySemesterCodes } from './last-registration-model.entity';

@Injectable()
export class LoginCourseService {
  private readonly logger = new ConsoleLogger(LoginCourseService.name);

  constructor(private connection: DataSource) {}

  public async courseCRNToCourse(
    courseCRN: number,
    semester: string, // 6-digit semester code
  ): Promise<CourseModel> {
    const semModel = await this.getOrTransitionSemester(semester);
    const courseSectionModel =
      await CourseSectionMappingModel.createQueryBuilder('section_mapping')
        .leftJoinAndSelect('section_mapping.course', 'course')
        .where(
          'section_mapping.crn = :courseCRN and course.semesterId = :semesterId',
          { courseCRN, semesterId: semModel.id },
        )
        .getOne();

    return courseSectionModel?.course;
  }

  // parses 6-digit semester code, where first 4 digits represent year and last 2 digits represent academic semester (ex: 202110)
  // NOTE: throws on anything else; an undefined season would make findOne({ season, year }) match any semester of that year
  public parseKhourySemester(khourySemester: string): {
    season: Season;
    year: number;
  } {
    const match = /^(\d{4})(\d{2})$/.exec(khourySemester ?? '');
    const season =
      match &&
      (Object.keys(khourySemesterCodes) as Season[]).find(
        (key) => khourySemesterCodes[key] === match[2],
      );
    if (!season)
      throw new Error(
        `Invalid Khoury semester code: ${JSON.stringify(khourySemester)}`,
      );
    let year = Number(match[1]);
    // edge case for Fall semester, included in the next academic year
    if (season === 'Fall') {
      year--;
    }

    return { season, year };
  }

  // Return SemesterModel for the given khoury semester string, creating it if it
  // does not already exist in the database. Courses from past semesters are NOT
  // disabled automatically: registration data for an upcoming semester arrives while
  // the current one is still in session, so disabling on semester creation took
  // in-session courses offline (2026-07-28). Old courses are disabled via the admin
  // panel instead.
  private async getOrTransitionSemester(khourySemester: string) {
    const { season, year } = this.parseKhourySemester(khourySemester);
    let semModel = await SemesterModel.findOne({ where: { season, year } });
    if (!semModel) {
      // NOTE: concurrent sign-ins can both miss; the unique (season, year) index keeps one row and the other re-reads it
      const inserted = await SemesterModel.createQueryBuilder()
        .insert()
        .values({ season, year })
        .orIgnore()
        .execute();
      semModel = await SemesterModel.findOneOrFail({ where: { season, year } });
      if (inserted.raw.length > 0)
        this.logger.log(
          `New semester created: ${season} ${year} (id=${semModel.id})`,
        );
    }
    return semModel;
  }
}
