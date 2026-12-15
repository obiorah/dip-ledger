import { Module } from '@nestjs/common';
import { AuditController } from '../audit/audit.controller.js';
import { DeviceController } from '../device/device.controller.js';
import { DeviceService } from '../device/device.service.js';
import { SettingsController } from '../settings/settings.controller.js';
import { InvitationService } from './invitation.service.js';
import { InvitationAcceptController, StaffController } from './staff.controller.js';
import { StaffService } from './staff.service.js';

// Staff, invitations, devices, settings and the audit log (PLT-04 to PLT-14, ROLE-01 to ROLE-04).
@Module({
  controllers: [
    StaffController,
    InvitationAcceptController,
    DeviceController,
    AuditController,
    SettingsController,
  ],
  providers: [StaffService, InvitationService, DeviceService],
})
export class StaffModule {}
