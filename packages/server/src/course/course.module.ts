import { Module } from '@nestjs/common';
import { CacheModule } from '@nestjs/cache-manager';
import { QueueModule } from '../queue/queue.module';
import { LoginModule } from '../login/login.module';
import { LoginCourseService } from '../login/login-course.service';
import { ProfileService } from '../profile/profile.service';
import { CourseController } from './course.controller';
import { CourseService } from './course.service';
import { HeatmapService } from './heatmap.service';
import { KhouryAdminModule } from '../khoury-admin/khoury-admin.module';

@Module({
  controllers: [CourseController],
  imports: [
    QueueModule,
    LoginModule,
    CacheModule.register(),
    KhouryAdminModule,
  ],
  providers: [
    LoginCourseService,
    ProfileService,
    HeatmapService,
    CourseService,
  ],
})
export class CourseModule {}
