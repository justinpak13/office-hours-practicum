import { Module } from '@nestjs/common';
import { CacheModule } from '@nestjs/cache-manager';
import { QueueModule } from '../queue/queue.module';
import { KhouryAdminModule } from '../khoury-admin/khoury-admin.module';
import { LoginModule } from '../login/login.module';
import { LoginCourseService } from '../login/login-course.service';
import { ProfileService } from '../profile/profile.service';
import { CourseController } from './course.controller';
import { CourseService } from './course.service';
import { HeatmapService } from './heatmap.service';

@Module({
  controllers: [CourseController],
  imports: [
    QueueModule,
    LoginModule,
    KhouryAdminModule,
    CacheModule.register(),
  ],
  providers: [
    LoginCourseService,
    ProfileService,
    HeatmapService,
    CourseService,
  ],
})
export class CourseModule {}
