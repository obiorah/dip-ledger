import { Module } from '@nestjs/common';
import { AuditController } from '../audit/audit.controller.js';
import { DeviceController } from '../device/device.controller.js';
import { DeviceRegistrationService } from '../device/device-registration.service.js';
import { DeviceService } from '../device/device.service.js';
import { DevicesController } from '../device/devices.controller.js';
import { SettingsController } from '../settings/settings.controller.js';
import { StationsController } from '../settings/stations.controller.js';
import { InvitationService } from './invitation.service.js';
import { InvitationAcceptController, StaffController } from './staff.controller.js';
import { StaffService } from './staff.service.js';

// Staff, invitations, devices, settings and the audit log (PLT-04 to PLT-14, ROLE-01 to ROLE-04,
// DEV-01).
@Module({
  controllers: [
    StaffController,
    InvitationAcceptController,
    DeviceController,
    DevicesController,
    AuditController,
    SettingsController,
    StationsController,
  ],
  providers: [StaffService, InvitationService, DeviceService, DeviceRegistrationService],
})
export class StaffModule {}
