// SPDX-License-Identifier: MPL-2.0

import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import {
  Asset,
  AssetLookup,
  AssetLookupQuery,
  AudioWaveform,
  CreateLinkPreview,
  LinkPreview,
  OfficePartParams,
  OfficePartQuery,
  OfficePreview,
  ThumbnailSize,
  UploadMetadata,
  VariantParams,
  VariantQuery,
  VideoFrameQuery,
} from './assets.ts';
import { AuditCsvQuery, AuditEvents, AuditEventsQuery } from './audit.ts';
import {
  BackupSettings,
  InstanceBackup,
  InstanceBackups,
  UpdateBackupSettings,
} from './backups.ts';
import {
  Board,
  BoardCounts,
  BoardDetail,
  BoardPreview,
  ClipBoardQuery,
  ClipBoards,
  CreateBoard,
  RecentBoard,
  RecentBoardQuery,
  ScheduleSources,
  ScheduleSourcesQuery,
  TrashedBoard,
  UnsortedSummary,
  UpdateBoard,
} from './boards.ts';
import { CalendarFeed } from './calendar.ts';
import { ClassificationCatalogs, ClassificationsQuery } from './classifications.ts';
import { BoardColumns, ClipRequest, ClipResult } from './clip.ts';
import {
  CommentCounts,
  CommentQuery,
  Comment as CommentSchema,
  CommentThread,
  CreateComment,
  ElementReactions,
  ElementRef,
  GuestComment,
  GuestCommentThread,
  GuestCreateComment,
  GuestUpdateComment,
  ReactionEmoji,
  Reactions,
  ReplyQuery,
  UpdateComment,
} from './comments.ts';
import {
  ApiError,
  Id,
  InvalidToken,
  ListPage,
  OutcomeUnknown,
  orNull,
  PageQuery,
  page,
  z,
} from './common.ts';
import { API_PREFIX, AUTH_PREFIX } from './constants.ts';
import {
  BulkCreateCrew,
  Crew,
  CrewCharacterReplaced,
  CrewCharacters,
  CrewMember,
  CrewMemberInput,
  MergeCrewMember,
  ReplaceCrewCharacter,
  UpdateCrewMember,
} from './crew.ts';
import { CreateDemoSandbox, DemoSandbox } from './demo.ts';
import { ElementDataMoved, MoveElementData } from './element-data.ts';
import { ExportSettings, UpdateExportSettings } from './export-settings.ts';
import {
  CreateFeedback,
  FeedbackAttachment,
  FeedbackReceipt,
  FeedbackReport,
  FeedbackSettings,
  FeedbackSettingsInput,
  FeedbackStatus,
} from './feedback.ts';
import {
  CreateGuestSession,
  CreateShareLink,
  GuestBoardSnapshot,
  GuestDenied,
  GuestPick,
  GuestReviewSummary,
  GuestSession,
  GuestVersions,
  SetPick,
  ShareLink,
  ShareLinkPicks,
  ShareLinkPreview,
  UpdateGuestSession,
  UpdateShareLink,
} from './guests.ts';
import { Diagnostics, Health, Instance, InstanceVersion } from './instance.ts';
import {
  InstanceMember,
  InstanceSettings,
  InstanceUpdates,
  MyStorage,
  StorageFiles,
  StorageFull,
  StorageLimits,
  StorageUsage,
  UpdateInstanceMember,
  UpdateInstanceSettings,
  UpdateStorageLimits,
} from './instance-admin.ts';
import { LoadTestRun, LoadTests, StartLoadTest } from './load-test.ts';
import {
  CreateMapPreview,
  MapPreview,
  MapSearchResults,
  MapTileQuery,
  SearchMapPlaces,
} from './maps.ts';
import {
  MarkAllRead,
  Notification,
  NotificationPreferences,
  NotificationQuery,
  UnreadCount,
  UpdateNotificationPreferences,
} from './notifications.ts';
import { GuestPlanSheetQuery, PlanSheetQuery } from './plan-sheet.ts';
import { UpdateUserPreferences, UserPreferences } from './preferences.ts';
import {
  CreateProject,
  CreateProjectGroup,
  Project,
  ProjectCreationDenied,
  ProjectGroup,
  ProjectMember,
  SetProjectGroup,
  SetProjectMember,
  SetProjectPin,
  UpdateProject,
  UpdateProjectGroup,
} from './projects.ts';
import {
  BoardReviews,
  ElementReview,
  ElementReviewEvent,
  GuestElementReview,
  GuestSetElementReview,
  ReviewHistoryQuery,
  SetElementReview,
} from './reviews.ts';
import {
  DayAttendance,
  EditSchedule,
  MySchedule,
  MyScheduleQuery,
  Schedule,
  ScheduleAttendance,
  SetCastLink,
  SetDayAttendance,
  ShootingDay,
  ShootingDayInput,
  UpdateShootingDay,
} from './schedule.ts';
import {
  CastAppearances,
  CastAppearancesQuery,
  PlanKit,
  PlanKitQuery,
  SearchQuery,
  SearchResult,
  TagCount,
} from './search.ts';
import {
  RetriedProblems,
  ServerAlerts,
  ServerLive,
  ServerStatus,
  ServerStatusQuery,
  UpdateServerAlerts,
} from './server-status.ts';
import {
  AcceptedInvitation,
  BoardAccess,
  BoardAccessEntry,
  CreateInvitation,
  Invitation,
  InvitationPreview,
  InvitationQuery,
  InvitationResult,
  Person,
  SetBoardGrant,
  UserSearchQuery,
} from './sharing.ts';
import { MyTasks } from './tasks.ts';
import { ImportIdempotencyKey, ProjectTransfer, ProjectTransfers } from './transfers.ts';
import {
  AccountSession,
  AppAuthorizationRedirect,
  AppToken,
  CreateAppAuthorization,
  CreatedPersonalToken,
  CreatePersonalToken,
  DeleteMe,
  DeleteMeBlocked,
  DenyAppAuthorization,
  ExchangeAppCode,
  PersonalToken,
  TokenProof,
  TokenProofKey,
  TokenProofRequest,
  UpdateMe,
  UploadAvatar,
  User,
} from './users.ts';
import {
  BoardRestoreQuery,
  BoardRestores,
  BoardVersion,
  BoardVersionConflict,
  BoardVersionQuery,
  BoardWriters,
  BoardWritersQuery,
  CreateBoardVersion,
  RestoredBoardVersion,
  UpdateBoardVersion,
} from './versions.ts';
import { StartVideoBackfill, UpdateVideoSettings, VideoRung, VideoSettingsView } from './video.ts';
import {
  CameraPackage,
  CameraPackageInput,
  CameraPackages,
  LensCheckInput,
  LensCheckQuery,
  LensCheckRemoval,
  LensChecks,
  UpdateCameraPackage,
  UpdateViewfinderPhoto,
  UpdateViewfinderSetting,
  ViewfinderPhoto,
  ViewfinderPhotoInput,
  ViewfinderPhotoQuery,
  ViewfinderPhotos,
  ViewfinderSetting,
} from './viewfinder.ts';

export const API_VERSION = '0.10.0';

const registry = new OpenAPIRegistry();

registry.registerComponent('securitySchemes', 'session', {
  type: 'apiKey',
  in: 'cookie',
  name: 'inkadra.session_token',
  description:
    'Session cookie set by the sign-in endpoints. Over HTTPS its name carries the `__Secure-` prefix.',
});
registry.registerComponent('securitySchemes', 'bearer', {
  type: 'http',
  scheme: 'bearer',
  description:
    'Personal or app token (browser clipper, mobile app, scripts): `ink_…`. Also accepted by ' +
    'the collab WebSocket as the Hocuspocus `token`.',
});

const json = <T extends z.ZodType>(schema: T) => ({ content: { 'application/json': { schema } } });
const errors = {
  400: { description: 'Invalid request', ...json(ApiError) },
  401: {
    description: 'Not signed in (for a recognised bearer token, details: InvalidToken)',
    ...json(ApiError),
  },
  403: {
    description:
      'Not allowed; also a token whose scope does not cover this route (decision 0137) or an ' +
      'administrator who must set up two-factor first',
    ...json(ApiError),
  },
  404: { description: 'Not found', ...json(ApiError) },
  503: {
    description:
      'Unavailable: the database is unreachable or busy; retry after `Retry-After` seconds ' +
      '(code `unavailable`, capability `unavailable-errors`)',
    ...json(ApiError),
  },
};
registry.register('InvalidToken', InvalidToken);
const secured: Array<Record<string, string[]>> = [{ session: [] }, { bearer: [] }];
const v1 = (path: string) => `${API_PREFIX}${path}`;
const idParam = (name: string) => z.object({ [name]: Id });
const idempotencyKeyHeader = z.object({
  'Idempotency-Key': z
    .string()
    .min(1)
    .max(128)
    .optional()
    .openapi({
      description:
        'Retry the same creation for seven days: a retry creates nothing and answers with the ' +
        'created resource as it is now (404 once it is gone); a changed payload returns 409.',
    }),
});
/** A change handed to the board: a 500 may leave it unknown whether it was made. */
const outcome = {
  500: {
    description:
      'The change may or may not have been made. OutcomeUnknown (`outcome_unknown`) explicitly ' +
      'reports uncertainty. A missing or unrecognized details.reason also means the outcome ' +
      'is unknown, including on legacy servers. Reconcile state before retrying; never infer ' +
      'that a retry is safe from the absence of a recognized reason.',
    ...json(ApiError),
  },
};
registry.register('OutcomeUnknown', OutcomeUnknown);

// Feedback ------------------------------------------------------------------
for (const prefix of ['/feedback', '/guest/links/{linkId}/feedback']) {
  const guest = prefix.includes('/guest/');
  const params = guest ? { params: idParam('linkId') } : {};
  registry.registerPath({
    method: 'get',
    path: v1(`${prefix}/status`),
    tags: ['Feedback'],
    security: secured,
    summary: 'Authenticated availability; guests require a live share-link session.',
    request: params,
    responses: { 200: { description: 'Availability', ...json(FeedbackStatus) }, ...errors },
  });
  registry.registerPath({
    method: 'post',
    path: v1(prefix),
    tags: ['Feedback'],
    security: secured,
    summary:
      'Save a reviewed report locally before GitHub delivery. Idempotent per reporter and requestId.',
    description:
      'Untrusted text is neutralized in GitHub. Guests: text and one screenshot (5 MiB), environment and page only; two reports/hour. Members: fifteen reports/hour; instance: 100/hour. Attachments expire after the configured retention, 90 days unless an administrator chose otherwise. Only administrators receive issue links.',
    request: { ...params, body: { required: true, ...json(CreateFeedback) } },
    responses: {
      201: { description: 'Durably accepted', ...json(FeedbackReceipt) },
      ...errors,
      409: { description: 'The destination of reports changed meanwhile', ...json(ApiError) },
      413: { description: 'Size limit exceeded' },
      429: { description: 'Rate limited' },
    },
  });
  registry.registerPath({
    method: 'post',
    path: v1(`${prefix}/attachments`),
    tags: ['Feedback'],
    security: secured,
    summary:
      'Upload one sniffed attachment before sending. Query kind and name; binary body. Owner bound; unsubmitted uploads expire after 24 hours.',
    request: {
      ...params,
      query: z.object({ kind: z.enum(['screenshot', 'video', 'file']), name: z.string().max(180) }),
      body: {
        required: true,
        content: {
          'application/octet-stream': { schema: z.string().openapi({ format: 'binary' }) },
        },
      },
    },
    responses: {
      201: { description: 'Uploaded', ...json(FeedbackAttachment) },
      ...errors,
      413: { description: '25 MiB per file, 100 MiB per video; guest screenshot 5 MiB' },
      429: { description: 'Rate limited' },
    },
  });
}
registry.registerPath({
  method: 'get',
  path: v1('/feedback/settings'),
  tags: ['Feedback'],
  security: secured,
  summary:
    'Administrator only: destination, repository, token status, guests and attachment retention.',
  responses: { 200: { description: 'Settings', ...json(FeedbackSettings) }, ...errors },
});
registry.registerPath({
  method: 'put',
  path: v1('/feedback/settings'),
  tags: ['Feedback'],
  security: secured,
  summary:
    'Administrator only: configure delivery. With a server token the GitHub repository must verify as private; without one, reports wait locally.',
  request: { body: { required: true, ...json(FeedbackSettingsInput) } },
  responses: { 200: { description: 'Saved', ...json(FeedbackSettings) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/feedback/reports'),
  tags: ['Feedback'],
  security: secured,
  summary: 'Administrator only: latest 100 local reports, including pending GitHub delivery.',
  responses: {
    200: { description: 'Reports', ...json(z.object({ items: z.array(FeedbackReport) })) },
    ...errors,
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/feedback/reports/{id}/retry'),
  tags: ['Feedback'],
  security: secured,
  summary:
    'Administrator only: send a waiting report now. Anything else is left alone; sending twice cannot open a second issue.',
  request: { params: z.object({ id: z.uuid() }) },
  responses: { 200: { description: 'Where it is now', ...json(FeedbackReceipt) }, ...errors },
});
registry.registerPath({
  method: 'delete',
  path: v1('/feedback/reports/{id}'),
  tags: ['Feedback'],
  security: secured,
  summary:
    'Administrator only: delete a report and its attachments from this instance. It is not sent afterwards; a copy already delivered to GitHub stays there.',
  request: { params: z.object({ id: z.uuid() }) },
  responses: { 204: { description: 'Deleted' }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/feedback/attachments/{token}'),
  tags: ['Feedback'],
  summary: 'Bearer link: anyone holding the random URL can open the attachment until it expires.',
  request: { params: z.object({ token: z.string().regex(/^[a-f0-9]{64}$/) }) },
  responses: {
    200: { description: 'Attachment; nosniff, no-store, sandboxed, no referrer' },
    404: errors[404],
  },
});

// Schedule ------------------------------------------------------------------
const crewPath = v1('/projects/{projectId}/crew');
const crewInvalid = {
  description:
    'Invalid request; also a newly linked `userId` without access to the project (a member, or ' +
    'a grant on one of its boards) or a character card that is not there. A link that does not ' +
    'change is not checked again.',
  ...json(ApiError),
};
registry.registerPath({
  security: secured,
  tags: ['Crew'],
  method: 'get',
  path: crewPath,
  summary: 'List private project crew',
  request: { params: idParam('projectId') },
  responses: { 200: { description: 'Crew', ...json(Crew) }, ...errors },
});
registry.registerPath({
  security: secured,
  tags: ['Crew'],
  method: 'post',
  path: crewPath,
  summary: 'Add a crew member',
  request: {
    headers: idempotencyKeyHeader,
    params: idParam('projectId'),
    body: json(CrewMemberInput),
  },
  responses: {
    201: { description: 'Created', ...json(CrewMember) },
    409: {
      description:
        'details.reason `character_taken`: the character card is already linked to the crew member in details.member.',
      ...json(ApiError),
    },
    ...errors,
    400: crewInvalid,
  },
});
registry.registerPath({
  security: secured,
  tags: ['Crew'],
  method: 'post',
  path: `${crewPath}/bulk`,
  summary: 'Add crew from a sheet atomically',
  request: { params: idParam('projectId'), body: json(BulkCreateCrew) },
  responses: {
    201: { description: 'Created', ...json(Crew) },
    ...errors,
    400: crewInvalid,
    409: {
      description:
        'Over the crew rows a demo project may hold, or a character already played by another member',
      ...json(ApiError),
    },
  },
});
registry.registerPath({
  security: secured,
  tags: ['Crew'],
  method: 'put',
  path: `${crewPath}/{memberId}`,
  summary: 'Update a crew member with revision checking',
  request: { params: z.object({ projectId: Id, memberId: Id }), body: json(UpdateCrewMember) },
  responses: {
    200: { description: 'Updated', ...json(CrewMember) },
    409: {
      description:
        'Stale revision; details.current contains the latest member. Or, with details.reason `character_taken`, the character card is already linked to the crew member in details.member.',
      ...json(ApiError),
    },
    ...errors,
    400: crewInvalid,
  },
});
registry.registerPath({
  security: secured,
  tags: ['Crew'],
  method: 'delete',
  path: `${crewPath}/{memberId}`,
  summary: 'Remove a crew member with revision checking',
  request: {
    params: z.object({ projectId: Id, memberId: Id }),
    body: json(z.object({ revision: z.number().int().min(1) }).strict()),
  },
  responses: {
    204: { description: 'Removed' },
    409: { description: 'Stale revision.', ...json(ApiError) },
    ...errors,
  },
});
registry.registerPath({
  security: secured,
  tags: ['Crew'],
  method: 'post',
  path: `${crewPath}/{memberId}/merge`,
  summary: 'Merge another crew member into this one',
  description:
    'Fills the blanks of this row from the other, keeps either link, moves the other row’s day calls here and removes it, in one transaction. Rows linked to different accounts or characters cannot be merged (400).',
  request: { params: z.object({ projectId: Id, memberId: Id }), body: json(MergeCrewMember) },
  responses: {
    200: { description: 'Merged', ...json(CrewMember) },
    409: { description: 'Stale revision of either row.', ...json(ApiError) },
    ...errors,
  },
});

registry.registerPath({
  security: secured,
  tags: ['Crew'],
  method: 'post',
  path: `${crewPath}/{memberId}/replace-character`,
  summary: 'Link a character card another crew member plays, in one step',
  description:
    'Saves this row with the edit given, which links the character card the row `from` plays, and unlinks it from `from`, in one transaction (decision 0144). Both revisions are checked. Sent again once done (the edit saved, `from` no longer playing the card), it answers the rows as they are without writing. Servers that answer it advertise `crew-replace-character`.',
  request: {
    params: z.object({ projectId: Id, memberId: Id }),
    body: json(ReplaceCrewCharacter),
  },
  responses: {
    200: { description: 'Replaced', ...json(CrewCharacterReplaced) },
    409: {
      description:
        'Stale revision: details.current holds the latest of this row, or details.from the latest of the other. Or, with details.reason `character_taken`, a third row plays the card too (details.member).',
      ...json(ApiError),
    },
    ...errors,
    400: crewInvalid,
  },
});
registry.registerPath({
  method: 'get',
  path: `${crewPath}/characters`,
  security: secured,
  tags: ['Crew'],
  summary: 'List character cards available to link',
  request: { params: idParam('projectId') },
  responses: { 200: { description: 'Characters', ...json(CrewCharacters) }, ...errors },
});

// Viewfinder (decision 0158) --------------------------------------------------
// Servers that answer these routes advertise `viewfinder`; on the others they are 404.
const viewfinderRoute = { security: secured, tags: ['Viewfinder'] };
const revisionBody = json(z.object({ revision: z.number().int().min(1) }).strict());
const staleRow = {
  description: 'Stale revision: details.current is the row as it is now.',
  ...json(ApiError),
};
registry.registerPath({
  ...viewfinderRoute,
  method: 'get',
  path: v1('/projects/{projectId}/camera-packages'),
  summary: 'List the camera packages of a project',
  request: { params: idParam('projectId') },
  responses: { 200: { description: 'Packages', ...json(CameraPackages) }, ...errors },
});
registry.registerPath({
  ...viewfinderRoute,
  method: 'post',
  path: v1('/projects/{projectId}/camera-packages'),
  summary: 'Add a camera package',
  request: {
    headers: idempotencyKeyHeader,
    params: idParam('projectId'),
    body: json(CameraPackageInput),
  },
  responses: {
    201: { description: 'Created', ...json(CameraPackage) },
    409: {
      description: 'details.reason `camera_package_limit`: the project has 50 already.',
      ...json(ApiError),
    },
    ...errors,
  },
});
registry.registerPath({
  ...viewfinderRoute,
  method: 'patch',
  path: v1('/camera-packages/{packageId}'),
  summary: 'Change a camera package with revision checking',
  request: { params: idParam('packageId'), body: json(UpdateCameraPackage) },
  responses: {
    200: { description: 'Updated', ...json(CameraPackage) },
    409: staleRow,
    ...errors,
  },
});
registry.registerPath({
  ...viewfinderRoute,
  method: 'delete',
  path: v1('/camera-packages/{packageId}'),
  summary: 'Remove a camera package with revision checking',
  request: { params: idParam('packageId'), body: revisionBody },
  responses: { 204: { description: 'Removed' }, 409: staleRow, ...errors },
});
registry.registerPath({
  ...viewfinderRoute,
  method: 'get',
  path: v1('/projects/{projectId}/photos'),
  summary: 'List viewfinder photos, newest first',
  description:
    'For project members only. With `boardId` and `elementId`, the photos of one scene. Positions are there only while the project keeps them.',
  request: { params: idParam('projectId'), query: ViewfinderPhotoQuery },
  responses: { 200: { description: 'Photos', ...json(ViewfinderPhotos) }, ...errors },
});
registry.registerPath({
  ...viewfinderRoute,
  method: 'post',
  path: v1('/projects/{projectId}/photos'),
  summary: 'Make a photo of an uploaded image or video',
  description:
    'The file is one this person uploaded to the project without a board. A scene whose card moved to another storyboard is stored where it is now.',
  request: {
    headers: idempotencyKeyHeader,
    params: idParam('projectId'),
    body: json(ViewfinderPhotoInput),
  },
  responses: {
    201: { description: 'Created', ...json(ViewfinderPhoto) },
    409: {
      description:
        'details.reason `photo_exists`: the file is a photo already, details.photoId. Without a reason, the scene is moving: try again.',
      ...json(ApiError),
    },
    ...errors,
    400: {
      description:
        'Invalid request, or a file that cannot be a photo. details.reason `photo_scene_missing`: the scene is on no board of the project; send the photo without it.',
      ...json(ApiError),
    },
  },
});
registry.registerPath({
  ...viewfinderRoute,
  method: 'patch',
  path: v1('/photos/{photoId}'),
  summary: 'Change the note, scene or position of a photo with revision checking',
  request: { params: idParam('photoId'), body: json(UpdateViewfinderPhoto) },
  responses: {
    200: { description: 'Updated', ...json(ViewfinderPhoto) },
    409: staleRow,
    ...errors,
  },
});
registry.registerPath({
  ...viewfinderRoute,
  method: 'delete',
  path: v1('/photos/{photoId}'),
  summary: 'Delete a photo with revision checking',
  description: 'Its file goes too, unless a board, a version, a guest pick or the logo uses it.',
  request: { params: idParam('photoId'), body: revisionBody },
  responses: { 204: { description: 'Deleted' }, 409: staleRow, ...errors },
});
registry.registerPath({
  ...viewfinderRoute,
  method: 'get',
  path: v1('/projects/{projectId}/viewfinder'),
  summary: 'Whether the project keeps where its photos were taken',
  request: { params: idParam('projectId') },
  responses: { 200: { description: 'Setting', ...json(ViewfinderSetting) }, ...errors },
});
registry.registerPath({
  ...viewfinderRoute,
  method: 'put',
  path: v1('/projects/{projectId}/viewfinder'),
  summary: 'Keep or stop keeping where photos are taken. Needs the owner role.',
  request: { params: idParam('projectId'), body: json(UpdateViewfinderSetting) },
  responses: {
    200: { description: 'Setting', ...json(ViewfinderSetting) },
    409: staleRow,
    ...errors,
  },
});
registry.registerPath({
  ...viewfinderRoute,
  method: 'get',
  path: v1('/lens-checks'),
  summary: "The checked angles of a phone model's cameras",
  request: { query: LensCheckQuery },
  responses: { 200: { description: 'Checks', ...json(LensChecks) }, ...errors },
});
registry.registerPath({
  ...viewfinderRoute,
  method: 'put',
  path: v1('/lens-checks'),
  summary: 'Save your own check of one camera of the phone',
  request: { query: LensCheckQuery, body: json(LensCheckInput) },
  responses: {
    200: { description: 'Checks', ...json(LensChecks) },
    409: {
      description: 'details.reason `lens_check_limit`: you have 50 checks already.',
      ...json(ApiError),
    },
    429: { description: 'More than 10 checks in a minute', ...json(ApiError) },
    ...errors,
  },
});
registry.registerPath({
  ...viewfinderRoute,
  method: 'delete',
  path: v1('/lens-checks'),
  summary: 'Remove your own check of one camera of the phone',
  request: { query: LensCheckRemoval },
  responses: { 204: { description: 'Removed' }, ...errors },
});

const schedulePath = v1('/boards/{boardId}/schedule');
for (const method of ['get', 'post'] as const) {
  registry.registerPath({
    method,
    path: v1('/me/calendar-feed'),
    tags: ['Account'],
    summary:
      method === 'get'
        ? 'Get or initialize your private calendar link'
        : 'Regenerate and revoke your calendar link',
    responses: {
      200: { description: 'Private link; never cache', ...json(CalendarFeed) },
      ...errors,
    },
  });
}
registry.registerPath({
  method: 'get',
  path: '/calendar/{token}.ics',
  tags: ['Account'],
  security: [{}],
  summary:
    'Private read-only calendar; bearer URL, rate limited; membership checked on every request',
  request: { params: z.object({ token: z.string() }) },
  responses: {
    200: {
      description: 'RFC 5545 calendar',
      content: { 'text/calendar': { schema: { type: 'string' } } },
    },
    304: { description: 'Unchanged' },
    404: errors[404],
    429: { description: 'Rate limited' },
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/me/tasks'),
  tags: ['Tasks'],
  security: secured,
  summary:
    'Open to-do items assigned to you in active projects and readable boards, ordered by due date.',
  responses: {
    200: { description: 'My tasks', ...json(MyTasks) },
    401: errors[401],
    403: errors[403],
  },
});

/** Days belong to the Production board once a project has one (decision 0123). */
const productionDays = {
  description:
    "A new day on a board other than the project's live Production board: details.reason " +
    "'production_board' and details.boardId, the Production board's id.",
  ...json(ApiError),
};
registry.registerPath({
  method: 'get',
  path: schedulePath,
  tags: ['Schedule'],
  security: secured,
  summary: 'Read shooting days for this board; requires viewer access.',
  request: { params: idParam('boardId') },
  responses: {
    200: { description: 'Shooting days ordered by date and id.', ...json(Schedule) },
    ...errors,
  },
});
registry.registerPath({
  method: 'post',
  path: schedulePath,
  tags: ['Schedule'],
  security: secured,
  summary: 'Create a project shooting day anchored to this board; requires editor access.',
  request: {
    headers: idempotencyKeyHeader,
    params: idParam('boardId'),
    body: json(ShootingDayInput),
  },
  responses: {
    201: { description: 'Created', ...json(ShootingDay) },
    ...errors,
    409: productionDays,
  },
});
registry.registerPath({
  method: 'post',
  path: `${schedulePath}/edit`,
  tags: ['Schedule'],
  security: secured,
  summary: 'Atomically edit shooting days, including cross-day moves and drag-created dates.',
  request: { params: idParam('boardId'), body: json(EditSchedule) },
  responses: {
    200: {
      description: 'Saved days and removed ids.',
      ...json(z.object({ items: z.array(ShootingDay), deleted: z.array(Id) })),
    },
    ...errors,
    409: {
      description:
        "Stale revision or removed day; or a new day on a board other than the project's live " +
        "Production board (details.reason 'production_board', details.boardId).",
      ...json(ApiError),
    },
  },
});
registry.registerPath({
  method: 'get',
  path: `${schedulePath}/attendance`,
  tags: ['Schedule'],
  security: secured,
  summary: 'Read cast links and presence responses; requires viewer access.',
  description:
    'People who can edit the schedule get every link and response; the others only their own.',
  request: { params: idParam('boardId') },
  responses: {
    200: { description: 'Links and responses', ...json(ScheduleAttendance) },
    ...errors,
  },
});
registry.registerPath({
  method: 'put',
  path: `${schedulePath}/cast-links`,
  tags: ['Schedule'],
  security: secured,
  summary: 'Link a cast name to an account with access to the board; requires editor access.',
  request: { params: idParam('boardId'), body: json(SetCastLink) },
  responses: { 204: { description: 'Saved' }, ...errors },
});
registry.registerPath({
  method: 'put',
  path: `${schedulePath}/{dayId}/attendance`,
  tags: ['Schedule'],
  security: secured,
  summary: 'Answer for yourself whether you can be on set this day.',
  description: 'Only people linked to a cast name of that day can answer, always for themselves.',
  request: { params: z.object({ boardId: Id, dayId: Id }), body: json(SetDayAttendance) },
  responses: { 200: { description: 'Saved', ...json(DayAttendance) }, ...errors },
});
registry.registerPath({
  method: 'put',
  path: `${schedulePath}/{dayId}`,
  tags: ['Schedule'],
  security: secured,
  summary: 'Replace a day and its ordered blocks with revision checking; requires editor access.',
  request: { params: z.object({ boardId: Id, dayId: Id }), body: json(UpdateShootingDay) },
  responses: {
    200: { description: 'Updated', ...json(ShootingDay) },
    ...errors,
    409: {
      description: 'Stale revision or removed day. Reload before editing.',
      ...json(ApiError),
    },
  },
});
registry.registerPath({
  method: 'delete',
  path: `${schedulePath}/{dayId}`,
  tags: ['Schedule'],
  security: secured,
  summary: 'Remove a shooting day; requires editor access and its current revision.',
  request: {
    params: z.object({ boardId: Id, dayId: Id }),
    body: json(z.object({ revision: z.number().int().min(1) }).strict()),
  },
  responses: {
    204: { description: 'Removed' },
    ...errors,
    409: { description: 'Stale revision or removed day.', ...json(ApiError) },
  },
});

registry.registerPath({
  method: 'get',
  path: v1('/me/shooting-days'),
  tags: ['Schedule'],
  security: secured,
  summary: 'Shooting days of every board you can open, between two local dates.',
  description:
    'For the Home: days in projects that are not archived, ordered by date, call time and id. ' +
    'Each day is checked with the same rule as GET /boards/{boardId}/schedule (viewer on its ' +
    'board), so days of boards you cannot open are left out. At most 62 days per request.',
  request: { query: MyScheduleQuery },
  responses: {
    200: { description: 'Shooting days', ...json(MySchedule) },
    400: errors[400],
    401: errors[401],
    403: errors[403],
  },
});

// Instance -------------------------------------------------------------------

registry.registerPath({
  method: 'get',
  path: v1('/instance/version'),
  tags: ['Instance'],
  security: secured,
  summary: 'Software version for signed-in users.',
  responses: { 200: { description: 'Version', ...json(InstanceVersion) }, ...errors },
});

registry.registerPath({
  method: 'get',
  path: v1('/health'),
  tags: ['Instance'],
  summary: 'Liveness and dependency checks, for Docker and reverse proxies.',
  responses: {
    200: { description: 'Healthy', ...json(Health) },
    503: { description: 'Unhealthy', ...json(Health) },
  },
});

registry.registerPath({
  method: 'get',
  path: v1('/instance'),
  tags: ['Instance'],
  summary: 'Public information the login screen and the apps need before signing in.',
  responses: { 200: { description: 'Instance', ...json(Instance) } },
});

registry.registerPath({
  method: 'post',
  path: v1('/demo/sandbox'),
  tags: ['Instance'],
  summary:
    'Demo only: makes a sandbox with the sample project and signs the visitor in (cookie). ' +
    'Refusals carry `details.reason` (DemoRefusalReason).',
  request: { body: json(CreateDemoSandbox) },
  responses: {
    201: { description: 'Sandbox', ...json(DemoSandbox) },
    ...errors,
    429: { description: 'Too many requests', ...json(ApiError) },
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/demo/sandbox'),
  tags: ['Instance'],
  security: secured,
  summary: 'Demo only: the sandbox of the signed-in visitor.',
  responses: { 200: { description: 'Sandbox', ...json(DemoSandbox) }, ...errors },
});
registry.registerPath({
  method: 'delete',
  path: v1('/demo/sandbox'),
  tags: ['Instance'],
  security: secured,
  summary: 'Demo only: removes the sandbox of the signed-in visitor now, with its files.',
  responses: { 204: { description: 'Removed' }, ...errors },
});

registry.registerPath({
  method: 'get',
  path: v1('/instance/settings'),
  tags: ['Instance'],
  security: secured,
  summary: 'Administrator only: instance branding and registration settings.',
  responses: { 200: { description: 'Settings', ...json(InstanceSettings) }, ...errors },
});
registry.registerPath({
  method: 'patch',
  path: v1('/instance/settings'),
  tags: ['Instance'],
  security: secured,
  summary:
    'Administrator only: persist instance name, registration mode and who can create projects.',
  request: { body: { required: true, ...json(UpdateInstanceSettings) } },
  responses: { 200: { description: 'Saved settings', ...json(InstanceSettings) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/instance/updates'),
  tags: ['Instance'],
  security: secured,
  summary:
    'Administrator only: the running version and the releases last read from GitHub; asks ' +
    'GitHub again first when the answer is older than 6 hours and the check is on.',
  responses: { 200: { description: 'Updates', ...json(InstanceUpdates) }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/instance/updates/check'),
  tags: ['Instance'],
  security: secured,
  summary: 'Administrator only: ask GitHub for releases now (at most once a minute; "Check now").',
  responses: { 200: { description: 'Updates', ...json(InstanceUpdates) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/instance/members'),
  tags: ['Instance'],
  security: secured,
  summary: 'Administrator only: directory of active and deactivated instance accounts.',
  description:
    'By name. Without `limit` every account in one answer; with `limit`, pages to follow by ' +
    '`nextCursor` (servers with the `list-pages` capability).',
  request: { query: ListPage },
  responses: {
    200: { description: 'Members', ...json(page(InstanceMember)) },
    ...errors,
  },
});
registry.registerPath({
  method: 'patch',
  path: v1('/instance/members/{userId}'),
  tags: ['Instance'],
  security: secured,
  summary:
    'Administrator only: change global role, deactivate/reactivate an account or let it create ' +
    'projects.',
  description:
    'Deactivation preserves content and memberships, revokes sessions and personal tokens and prevents sign-in. The last active administrator cannot be demoted or deactivated. Invitations never grant administrator privileges.',
  request: {
    params: z.object({ userId: Id }),
    body: { required: true, ...json(UpdateInstanceMember) },
  },
  responses: {
    200: { description: 'Updated', ...json(z.object({ ok: z.literal(true) })) },
    ...errors,
    409: { description: 'Last active administrator', ...json(ApiError) },
  },
});

registry.registerPath({
  method: 'get',
  path: v1('/diagnostics'),
  tags: ['Instance'],
  summary: 'Installation self-check: proxy, URL, database, queue and storage.',
  description:
    'Open to anyone while the instance has no accounts, so the person installing it can check ' +
    'the setup before signing up; `expected` and `actual` are then always null. Afterwards ' +
    'administrators only. Rate limited.',
  security: [{}, ...secured],
  responses: {
    200: { description: 'Diagnostics', ...json(Diagnostics) },
    401: errors[401],
    403: errors[403],
    429: { description: 'Too many requests', ...json(ApiError) },
  },
});

// Auth (Better Auth) ----------------------------------------------------------

const Credentials = z
  .object({ email: z.email(), password: z.string().min(10).max(128) })
  .openapi('Credentials');
const SignUp = Credentials.extend({ name: z.string().min(1).max(120) }).openapi('SignUp');
/** Errors from /api/auth come from Better Auth and use this shape instead of ApiError. */
const AuthError = z
  .object({ code: z.string().optional(), message: z.string() })
  .openapi('AuthError');
const authErrors = {
  400: { description: 'Invalid request', ...json(AuthError) },
  401: { description: 'Wrong credentials', ...json(AuthError) },
  403: { description: 'Registration closed (code REGISTRATION_CLOSED)', ...json(AuthError) },
};

const Session = z
  .object({
    user: User,
    session: z.object({ id: z.string(), expiresAt: z.string() }),
  })
  .openapi('Session');

registry.registerPath({
  method: 'post',
  path: `${AUTH_PREFIX}/sign-up/email`,
  tags: ['Auth'],
  summary: 'Create an account. Allowed only while registration is `first-user` or `open`.',
  request: { body: json(SignUp) },
  responses: { 200: { description: 'Signed up and signed in', ...json(Session) }, ...authErrors },
});
registry.registerPath({
  method: 'post',
  path: `${AUTH_PREFIX}/sign-in/email`,
  tags: ['Auth'],
  summary: 'Sign in with email and password. Sets the session cookie.',
  request: { body: json(Credentials) },
  responses: { 200: { description: 'Signed in', ...json(Session) }, 401: authErrors[401] },
});
registry.registerPath({
  method: 'post',
  path: `${AUTH_PREFIX}/sign-out`,
  tags: ['Auth'],
  summary: 'Sign out and clear the session cookie.',
  security: secured,
  responses: { 200: { description: 'Signed out' } },
});
registry.registerPath({
  method: 'post',
  path: `${AUTH_PREFIX}/sign-in/social`,
  tags: ['Auth'],
  summary:
    'Start sign-in with Google (`provider: "google"`, when Instance.auth.google is true) or an ' +
    'OIDC provider (`provider`: an id from Instance.auth.oidc).',
  description:
    'Answers with the provider address to open (`url`); the provider sends the person back to ' +
    '`/api/auth/callback/{provider}`, which sets the session cookie and redirects to ' +
    '`callbackURL`. ' +
    'Accounts with the same verified email are linked. In `invite` mode a new person needs an ' +
    'invitation claimed first (see POST /invitations/by-token/{token}/claim).',
  request: {
    body: json(
      z.object({
        provider: z.string().openapi({ example: 'google' }),
        callbackURL: z.string().optional(),
        errorCallbackURL: z.string().optional(),
      }),
    ),
  },
  responses: {
    200: { description: 'Where to send the browser', ...json(z.object({ url: z.url() })) },
  },
});
registry.registerPath({
  method: 'post',
  path: `${AUTH_PREFIX}/sign-in/magic-link`,
  tags: ['Auth'],
  summary: 'Email a sign-in link, when Instance.auth.magicLink is true. Valid 15 minutes.',
  description:
    'Always answers 200, whether or not the address has an account, so addresses cannot be ' +
    'probed. Without an account and outside `open` registration no email is sent.',
  request: {
    body: json(z.object({ email: z.email(), callbackURL: z.string().optional() })),
  },
  responses: { 200: { description: 'Accepted' } },
});
registry.registerPath({
  method: 'post',
  path: `${AUTH_PREFIX}/two-factor/verify-totp`,
  tags: ['Auth'],
  summary: 'Second step of a sign-in when the account has two-factor authentication.',
  description:
    'Sign-in answers `{ twoFactorRedirect: true }` instead of a session for these accounts. ' +
    'Send the 6-digit code from the authenticator app here, or a backup code to ' +
    '`/two-factor/verify-backup-code` (`{ code }`). Enable with `/two-factor/enable` ' +
    '(`{ password }`, answers `totpURI` and `backupCodes`), then confirm with a first code here; ' +
    'disable with `/two-factor/disable` (`{ password }`).',
  request: {
    body: json(z.object({ code: z.string().length(6), trustDevice: z.boolean().optional() })),
  },
  responses: { 200: { description: 'Signed in', ...json(Session) }, 401: authErrors[401] },
});
registry.registerPath({
  method: 'get',
  path: `${AUTH_PREFIX}/get-session`,
  tags: ['Auth'],
  summary: 'Current session, or null.',
  responses: { 200: { description: 'Session', ...json(orNull(Session)) } },
});

registry.registerPath({
  method: 'get',
  path: v1('/instance/classifications'),
  tags: ['Instance'],
  security: secured,
  request: { query: ClassificationsQuery },
  responses: {
    200: { description: 'Instance-wide classification catalogs', ...json(ClassificationCatalogs) },
    ...errors,
  },
});
registry.registerPath({
  method: 'put',
  path: v1('/instance/classifications'),
  tags: ['Instance'],
  security: secured,
  request: { body: json(ClassificationCatalogs) },
  responses: {
    200: {
      description:
        'Administrator update; revision prevents lost edits. An ID may be removed only when the ' +
        'value was added on this instance and nothing uses it (capability `classification-delete`); ' +
        'otherwise 409 with details.reason `classification_in_use` or 400.',
      ...json(ClassificationCatalogs),
    },
    ...errors,
    409: {
      description:
        'A value in use (details.reason `classification_in_use`), or the configuration changed meanwhile',
      ...json(ApiError),
    },
  },
});

// Me -------------------------------------------------------------------------

registry.registerPath({
  method: 'get',
  path: v1('/me'),
  tags: ['Users'],
  security: secured,
  responses: {
    200: { description: 'Signed-in user', ...json(User) },
    401: errors[401],
    403: errors[403],
  },
});
registry.registerPath({
  method: 'patch',
  path: v1('/me'),
  tags: ['Users'],
  security: secured,
  request: { body: json(UpdateMe) },
  responses: { 200: { description: 'Updated', ...json(User) }, ...errors },
});

registry.registerPath({
  method: 'put',
  path: v1('/me/avatar'),
  tags: ['Users'],
  security: [{ session: [] }],
  request: { body: json(UploadAvatar) },
  responses: { 200: { description: 'Updated avatar', ...json(User) }, ...errors },
});
registry.registerPath({
  method: 'delete',
  path: v1('/me/avatar'),
  tags: ['Users'],
  security: [{ session: [] }],
  responses: { 200: { description: 'Removed avatar', ...json(User) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/users/{userId}/avatar/{version}'),
  tags: ['Users'],
  security: secured,
  request: { params: z.object({ userId: Id, version: z.uuid() }) },
  responses: {
    200: {
      description: 'Current profile image',
      content: { 'image/webp': { schema: { type: 'string', format: 'binary' } } },
    },
    ...errors,
  },
});

registry.registerPath({
  method: 'delete',
  path: v1('/me'),
  tags: ['Users'],
  security: [{ session: [] }],
  summary: 'Delete the account, its sessions and tokens, and the projects nobody else is in.',
  description:
    'Not available with a bearer token. Cards and files the person added to shared projects ' +
    'stay, without an author.',
  request: { body: json(DeleteMe) },
  responses: {
    204: { description: 'Deleted' },
    ...errors,
    409: {
      description:
        'Sole owner of shared projects (details: DeleteMeBlocked), or last active instance administrator.',
      ...json(ApiError),
    },
    429: { description: 'Too many requests', ...json(ApiError) },
  },
});
registry.register('DeleteMeBlocked', DeleteMeBlocked);
registry.registerPath({
  method: 'get',
  path: v1('/me/sessions'),
  tags: ['Users'],
  security: [{ session: [] }],
  summary: 'Browsers signed in to the account, without their tokens.',
  responses: {
    200: { description: 'Sessions', ...json(z.object({ items: z.array(AccountSession) })) },
    401: errors[401],
    403: errors[403],
  },
});
registry.registerPath({
  method: 'delete',
  path: v1('/me/sessions/{sessionId}'),
  tags: ['Users'],
  security: [{ session: [] }],
  summary: 'Sign a browser out of the account. Ending the current session signs out.',
  request: { params: idParam('sessionId') },
  responses: { 204: { description: 'Ended' }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/me/tokens'),
  tags: ['Users'],
  security: [{ session: [] }],
  summary: 'Personal and app tokens of the signed-in person.',
  responses: {
    200: { description: 'Tokens', ...json(z.object({ items: z.array(PersonalToken) })) },
    401: errors[401],
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/me/tokens'),
  tags: ['Users'],
  security: [{ session: [] }],
  summary: 'Create a personal token, for scripts or a self-built app.',
  request: { body: json(CreatePersonalToken) },
  responses: {
    201: { description: 'Created', ...json(CreatedPersonalToken) },
    409: { description: 'Too many tokens', ...json(ApiError) },
    ...errors,
  },
});
registry.registerPath({
  method: 'delete',
  path: v1('/me/tokens/{tokenId}'),
  tags: ['Users'],
  security: secured,
  summary: 'Revoke a token. A token can revoke itself (sign out of the app).',
  request: { params: idParam('tokenId') },
  responses: { 204: { description: 'Revoked' }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/me/token-proof-key'),
  tags: ['Users'],
  security: [{ bearer: [] }],
  summary: 'The proof key of the calling app token (decision 0113).',
  description:
    'Made at the first call and returned again while the token lives; deleted with it. The ' +
    'app keeps it like the token and uses it with POST /token-proof to check that the server ' +
    'answering is this one before it sends the token on a network it has not confirmed. Clients ' +
    'ask for it only where the token may already go, and fail closed (decision 0113).',
  responses: {
    200: { description: 'Proof key', ...json(TokenProofKey) },
    401: errors[401],
    403: {
      description:
        'Not an app token (a browser session or a personal API token), or an administrator without two-factor authentication',
      ...json(ApiError),
    },
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/token-proof'),
  tags: ['Users'],
  security: [{}],
  summary: 'Prove this server holds a proof key, over a fresh nonce (decision 0113).',
  description:
    'No token is sent. The answer is an HMAC with the key over the purpose, the instance id, ' +
    'the key id and the nonce; the client checks it with its own copy of the key. Rate ' +
    'limited (30 a minute per address, 10 a minute per key); unknown, revoked and expired keys ' +
    'get the same 404.',
  request: { body: json(TokenProofRequest) },
  responses: {
    200: { description: 'Proof', ...json(TokenProof) },
    400: errors[400],
    404: { description: 'Unknown key, or its token was revoked or expired', ...json(ApiError) },
    429: { description: 'Too many requests', ...json(ApiError) },
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/app-authorizations'),
  tags: ['Users'],
  security: [{ session: [] }],
  summary: 'Allow an official app to act as the signed-in person; called by /authorize.',
  description:
    'Apps open `<server>/authorize?client_id=<clipper|mobile>&redirect_uri=…&state=…&' +
    'code_challenge=…&code_challenge_method=S256&device_name=…` in a browser. The page shows ' +
    'which app and device ask for access; once the person allows it, it sends this request ' +
    'and follows `redirectTo`, and the app exchanges the code. The redirect address must be ' +
    'one of the exact addresses allowed for the client (see AppClient).',
  request: { body: json(CreateAppAuthorization) },
  responses: { 200: { description: 'Redirect', ...json(AppAuthorizationRedirect) }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/app-authorizations/deny'),
  tags: ['Users'],
  security: [{ session: [] }],
  summary: 'Tell an official app that the person denied it; called by /authorize.',
  description:
    'Checks the redirect address like `POST /app-authorizations` and answers with it plus ' +
    '`error=access_denied` and `state` (RFC 6749 §4.1.2.1). No code is issued.',
  request: { body: json(DenyAppAuthorization) },
  responses: { 200: { description: 'Redirect', ...json(AppAuthorizationRedirect) }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/app-authorizations/token'),
  tags: ['Users'],
  security: [{}],
  summary: 'Exchange an authorization code and its PKCE verifier for an app token.',
  request: { body: json(ExchangeAppCode) },
  responses: {
    200: { description: 'Token', ...json(AppToken) },
    400: { description: 'Unknown, used or expired code, or wrong verifier', ...json(ApiError) },
    409: { description: 'Too many tokens', ...json(ApiError) },
    429: { description: 'Too many requests', ...json(ApiError) },
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/users/search'),
  tags: ['Users'],
  security: secured,
  summary: 'People to share with: those who share a project with you, or an exact email.',
  description:
    'Only for people who can share (editor or owner of at least one project or board). An ' +
    'exact email match finds only accounts whose address is verified, and confirms that the ' +
    'account exists, so the endpoint is rate limited (30 searches a minute).',
  request: { query: UserSearchQuery },
  responses: {
    200: { description: 'At most 10 people', ...json(z.object({ items: z.array(Person) })) },
    401: errors[401],
    403: errors[403],
    404: { description: 'No project `projectId` you can open', ...json(ApiError) },
    429: { description: 'Too many requests', ...json(ApiError) },
  },
});

registry.registerPath({
  method: 'get',
  path: v1('/instance/storage'),
  tags: ['Instance'],
  security: [{ session: [] }],
  summary: 'Administrator-only sum of original asset sizes; excludes derived files and database.',
  responses: {
    200: {
      description: 'Original asset usage',
      ...json(StorageUsage),
    },
    ...errors,
  },
});

registry.registerPath({
  method: 'get',
  path: v1('/instance/storage-limits'),
  tags: ['Instance'],
  security: secured,
  summary: 'Administrator only: storage limits, with the space used and the disk.',
  responses: { 200: { description: 'Limits', ...json(StorageLimits) }, ...errors },
});
registry.registerPath({
  method: 'patch',
  path: v1('/instance/storage-limits'),
  tags: ['Instance'],
  security: secured,
  summary: 'Administrator only: change storage limits (decision 0081).',
  description:
    'A limit below the space already used is allowed: nothing is deleted, new files are ' +
    'refused. A limit set by the server environment cannot be changed (403).',
  request: { body: { required: true, ...json(UpdateStorageLimits) } },
  responses: { 200: { description: 'Saved', ...json(StorageLimits) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/instance/video-settings'),
  tags: ['Instance'],
  security: secured,
  summary: 'Administrator only: playable video copies, with the encoder and the library.',
  responses: { 200: { description: 'Settings', ...json(VideoSettingsView) }, ...errors },
});
registry.registerPath({
  method: 'patch',
  path: v1('/instance/video-settings'),
  tags: ['Instance'],
  security: secured,
  summary: 'Administrator only: change the quality, the rungs and live playback (0128).',
  description:
    'Applies to videos uploaded from now on; existing copies change only through a ' +
    'regeneration. A setting fixed by the server environment cannot be changed (403).',
  request: { body: { required: true, ...json(UpdateVideoSettings) } },
  responses: { 200: { description: 'Saved', ...json(VideoSettingsView) }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/instance/video-settings/benchmark'),
  tags: ['Instance'],
  security: secured,
  summary: 'Administrator only: detect the encoder and measure live playback again.',
  description:
    'Queued on the worker, as at its start; `VideoSettingsView.benchmark` says when it ends. ' +
    '409 while one runs.',
  responses: { 202: { description: 'Started', ...json(VideoSettingsView) }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/instance/video-settings/reprocess'),
  tags: ['Instance'],
  security: secured,
  summary: 'Administrator only: make again the copies that are missing or made otherwise.',
  description:
    'A low-priority backfill: new uploads go first, the old copy stays until the new one is ' +
    'ready. 409 while one runs.',
  request: { body: { required: true, ...json(StartVideoBackfill) } },
  responses: { 202: { description: 'Started', ...json(VideoSettingsView) }, ...errors },
});
registry.registerPath({
  method: 'delete',
  path: v1('/instance/video-settings/reprocess'),
  tags: ['Instance'],
  security: secured,
  summary: 'Administrator only: stop the regeneration; copies already made stay.',
  responses: { 200: { description: 'Stopped', ...json(VideoSettingsView) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/instance/members/{userId}/files'),
  tags: ['Instance'],
  security: secured,
  summary: 'Administrator only: the 50 largest files of a person.',
  description: 'Files in projects the administrator cannot open are only counted.',
  request: { params: z.object({ userId: Id }) },
  responses: { 200: { description: 'Files', ...json(StorageFiles) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/me/storage'),
  tags: ['Users'],
  security: secured,
  summary: 'The space the signed-in person uses, and their limit.',
  responses: { 200: { description: 'Space', ...json(MyStorage) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/me/storage/files'),
  tags: ['Users'],
  security: secured,
  summary: 'The 50 largest files the signed-in person uploaded.',
  responses: {
    200: { description: 'Files', ...json(StorageFiles) },
    ...errors,
    429: { description: 'Too many requests', ...json(ApiError) },
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/me/storage/request'),
  tags: ['Users'],
  security: secured,
  summary: 'Ask the administrators for more space: an Inbox alert, at most one a day.',
  responses: {
    200: { description: 'Sent, or already sent today', ...json(z.object({ sent: z.boolean() })) },
    ...errors,
  },
});

// Project export and import, instance backups (decision 0037) -------------------

const zipBody = z.string().openapi({ format: 'binary' });
const transferLocation = {
  Location: {
    description: '`/api/v1/transfers/{transferId}`: poll it until `ready` or `failed`.',
    schema: { type: 'string' as const },
  },
};
registry.registerPath({
  method: 'post',
  path: v1('/projects/{projectId}/exports'),
  tags: ['Transfers'],
  security: secured,
  summary:
    'Start an export of the project as an archive: owners and editors of the project whose ' +
    'role on every board, the trash included, may download originals (decision 0148); 403 ' +
    'with the reason otherwise. An export of the same project already queued or running for ' +
    'the caller is returned instead. Sessions and personal tokens.',
  request: { params: idParam('projectId') },
  responses: {
    202: { description: 'Export queued', headers: transferLocation, ...json(ProjectTransfer) },
    ...errors,
    409: { description: 'Another export of this project is still running', ...json(ApiError) },
    429: { description: 'Too many requests', ...json(ApiError) },
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/projects/import'),
  tags: ['Transfers'],
  security: secured,
  summary:
    'Import a project archive as a new project owned by the caller. The body is the zip ' +
    '(`application/zip`, with Content-Length, at most `IMPORT_MAX_SIZE`); the worker checks ' +
    'and reads it afterwards. One import at a time per person. Sessions and personal tokens. ' +
    'Refused with 403 (details: ProjectCreationDenied) when the caller cannot create projects.',
  description:
    'Retry safely with `Idempotency-Key` (decision 0127, capability `idempotent-import`): the ' +
    'key is checked after sign-in, the project-creation check, Content-Type and Content-Length ' +
    'and before the one-import-at-a-time check and the archive, so a retry is answered without ' +
    'reading the archive again. Without the header nothing changes.',
  request: {
    headers: z.object({
      'Idempotency-Key': ImportIdempotencyKey.optional().openapi({
        description:
          'Remembered for seven days per person. A retry with the same key starts nothing and ' +
          'answers 202 with the transfer of the first import as it is now, whatever its status ' +
          '(`queued`, `running`, `ready`, `failed` including `cancelled`); 404 once that ' +
          'transfer was removed; 409 when Content-Length differs from the first request. Two ' +
          'requests with the same key received at once make one import: the later one ' +
          'discards its archive and answers like a retry.',
      }),
    }),
    body: { required: true, content: { 'application/zip': { schema: zipBody } } },
  },
  responses: {
    202: {
      description: 'Import queued, or the import this Idempotency-Key started',
      headers: transferLocation,
      ...json(ProjectTransfer),
    },
    409: {
      description:
        'Another import of the caller is still running, or Idempotency-Key was used with a ' +
        'different Content-Length',
      ...json(ApiError),
    },
    411: { description: 'No Content-Length', ...json(ApiError) },
    413: { description: 'Larger than the instance accepts', ...json(ApiError) },
    415: { description: 'Not application/zip', ...json(ApiError) },
    ...errors,
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/transfers'),
  tags: ['Transfers'],
  security: secured,
  summary: "The caller's exports and imports of the last seven days.",
  responses: { 200: { description: 'Transfers', ...json(ProjectTransfers) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/transfers/import-requests/{idempotencyKey}'),
  tags: ['Transfers'],
  security: secured,
  summary:
    "The caller's import started with this `Idempotency-Key` (decision 0127, capability " +
    '`idempotent-import`), as it is now. Lets a client that lost the answer of ' +
    '`POST /projects/import` find out whether it was accepted without sending the archive ' +
    'again. 404 when the caller has no such import: never received (or still being ' +
    'received), started by someone else, removed, or the key is older than seven days. A 404 ' +
    'means a retry of the POST with the same key is safe (for an import started within the ' +
    'last seven days). Sessions and personal tokens.',
  request: { params: z.object({ idempotencyKey: ImportIdempotencyKey }) },
  responses: { 200: { description: 'Transfer', ...json(ProjectTransfer) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/transfers/{transferId}'),
  tags: ['Transfers'],
  security: secured,
  summary: 'One export or import of the caller.',
  request: { params: idParam('transferId') },
  responses: { 200: { description: 'Transfer', ...json(ProjectTransfer) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/transfers/{transferId}/download'),
  tags: ['Transfers'],
  security: secured,
  summary:
    'The archive of a ready export, for the person who asked for it while they can still ' +
    'edit the project. Sent as an attachment named after the project ' +
    '(`Content-Disposition`, ASCII fallback and RFC 5987 `filename*`).',
  request: { params: idParam('transferId') },
  responses: {
    ...errors,
    200: { description: 'Project archive', content: { 'application/zip': { schema: zipBody } } },
    404: { description: 'No such transfer of the caller, or an import', ...json(ApiError) },
    409: { description: 'Not ready yet, or failed', ...json(ApiError) },
    410: { description: 'Expired and removed', ...json(ApiError) },
  },
});
registry.registerPath({
  method: 'delete',
  path: v1('/transfers/{transferId}'),
  tags: ['Transfers'],
  security: secured,
  summary:
    'Remove an export or import of the caller. One still queued or running is marked ' +
    '`failed` (`cancelled`) at once; the worker checks the row between steps and stops, ' +
    'whichever process runs it.',
  request: { params: idParam('transferId') },
  responses: { 204: { description: 'Removed' }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/transfers/{transferId}/cancel'),
  tags: ['Transfers'],
  security: secured,
  summary:
    'Cancel an export or import of the caller that is still `queued` or `running` (decision ' +
    '0125): it becomes `failed` (`cancelled`) and stays in the list; the worker stops at its ' +
    'next step. Never removes anything: a transfer already `ready` or `failed` (cancelled ' +
    'included, so a second cancel) answers 409 `conflict` with details: ProjectTransfer, the ' +
    'transfer as it is now. Servers advertise the capability `transfer-cancel`; older ones ' +
    'answer 404 like an unknown transfer. Sessions and personal tokens.',
  request: { params: idParam('transferId') },
  responses: {
    200: { description: 'Cancelled', ...json(ProjectTransfer) },
    409: { description: 'Already ready or failed (details: ProjectTransfer)', ...json(ApiError) },
    ...errors,
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/instance/backups'),
  tags: ['Instance'],
  security: secured,
  summary:
    'Administrator only, signed-in session (no personal tokens): backup settings, schedule and recent backups.',
  responses: { 200: { description: 'Backups', ...json(InstanceBackups) }, ...errors },
});
registry.registerPath({
  method: 'patch',
  path: v1('/instance/backups/settings'),
  tags: ['Instance'],
  security: secured,
  summary: 'Administrator only, signed-in session: nightly backup time, retention, on or off.',
  request: { body: { required: true, ...json(UpdateBackupSettings) } },
  responses: { 200: { description: 'Saved settings', ...json(BackupSettings) }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/instance/backups'),
  tags: ['Instance'],
  security: secured,
  summary:
    'Administrator only, signed-in session: back up now. Archives are never served over ' +
    'HTTP; administrators copy them from `DATA_DIR/backups` or the bucket.',
  responses: {
    202: { description: 'Backup started', ...json(InstanceBackup) },
    409: { description: 'A backup is already running', ...json(ApiError) },
    ...errors,
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/instance/load-tests'),
  tags: ['Instance'],
  security: secured,
  summary:
    'Administrator only, signed-in session (capability `load-test`): presets, guard limits ' +
    'and the last load tests run by the instance on itself (#908).',
  responses: { 200: { description: 'Load tests', ...json(LoadTests) }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/instance/load-tests'),
  tags: ['Instance'],
  security: secured,
  summary:
    'Administrator only, signed-in session: start a load test now or schedule it. It loads ' +
    'this instance, creates a test account and project and deletes them at the end. A 400 ' +
    'when `at` is past or more than 7 days ahead.',
  request: { body: { required: true, ...json(StartLoadTest) } },
  responses: {
    202: { description: 'Scheduled (starts at once without `at`)', ...json(LoadTestRun) },
    409: {
      description:
        'Refused: `details.reason` is `loadtest_running`, `backup_running`, ' +
        '`transfer_running`, `under_load`, `no_worker`, `no_metrics` (no recent heartbeat of ' +
        'the web and collaboration roles) or `shared_process` (`large` without a separate ' +
        'worker role)',
      ...json(ApiError),
    },
    ...errors,
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/instance/load-tests/{runId}/stop'),
  tags: ['Instance'],
  security: secured,
  summary:
    'Administrator only, signed-in session: cancel a scheduled load test, or stop a running ' +
    'one (it cleans up, then reads `stopped`).',
  request: { params: idParam('runId') },
  responses: {
    200: { description: 'Cancelled or stopping', ...json(LoadTestRun) },
    409: { description: 'Already over', ...json(ApiError) },
    ...errors,
  },
});

registry.registerPath({
  method: 'get',
  path: v1('/instance/audit'),
  tags: ['Instance'],
  security: secured,
  summary:
    'Administrator only, signed-in session: the audit log (#806), newest first. Role and ' +
    'member changes, invitations, sharing, share links, tokens, settings, backups, deleted ' +
    'projects and accounts, failed sign-ins and lockouts. Kept for `retentionDays`.',
  request: { query: AuditEventsQuery },
  responses: { 200: { description: 'Audit events', ...json(AuditEvents) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/instance/audit.csv'),
  tags: ['Instance'],
  security: secured,
  summary:
    'Administrator only, signed-in session: every audit event of the filter as one CSV file ' +
    '(#897), newest first, streamed. UTF-8 with a byte order mark, CRLF line ends; columns ' +
    '`at` (ISO 8601, UTC), `action`, `actor_id`, `actor_name`, `target_type`, `target_id`, ' +
    '`project_id`, `ip`, `details` (JSON). A cell that starts with `=`, `+`, `-`, `@`, a tab or ' +
    "a carriage return gets a `'` in front. Capability `audit-csv`.",
  request: { query: AuditCsvQuery },
  responses: {
    200: { description: 'Audit events as CSV', content: { 'text/csv': { schema: z.string() } } },
    ...errors,
  },
});

// Server page (#514) ----------------------------------------------------------

registry.registerPath({
  method: 'get',
  path: v1('/instance/server'),
  tags: ['Instance'],
  security: secured,
  summary:
    'Administrator only, signed-in session: health, resources and their history over `range`, ' +
    'jobs, people on boards, problems of the last 7 days and alert settings.',
  request: { query: ServerStatusQuery },
  responses: { 200: { description: 'Server status', ...json(ServerStatus) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/instance/server/live'),
  tags: ['Instance'],
  security: secured,
  summary:
    'Administrator only, signed-in session: the values of now and the newest history points ' +
    'of `range`, from the monitor store alone, cheap enough to ask every few seconds. Only on ' +
    'servers that advertise the capability `server-live`.',
  request: { query: ServerStatusQuery },
  responses: { 200: { description: 'Live values', ...json(ServerLive) }, ...errors },
});
registry.registerPath({
  method: 'patch',
  path: v1('/instance/server/alerts'),
  tags: ['Instance'],
  security: secured,
  summary: 'Administrator only, signed-in session: whether and how administrators are alerted.',
  request: { body: { required: true, ...json(UpdateServerAlerts) } },
  responses: { 200: { description: 'Saved settings', ...json(ServerAlerts) }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/instance/server/problems/{problemId}/seen'),
  tags: ['Instance'],
  security: secured,
  summary: 'Administrator only: marks a problem seen until it happens again.',
  request: { params: z.object({ problemId: z.string().min(1).max(200) }) },
  responses: { 204: { description: 'Marked' }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/instance/server/problems/seen'),
  tags: ['Instance'],
  security: secured,
  summary: 'Administrator only: marks every problem seen.',
  responses: { 204: { description: 'Marked' }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/instance/server/problems/{problemId}/retry'),
  tags: ['Instance'],
  security: secured,
  summary: 'Administrator only: runs the failed job of a problem again.',
  request: { params: z.object({ problemId: z.string().min(1).max(200) }) },
  responses: {
    202: { description: 'Queued again' },
    409: { description: 'The job is gone or cannot run again', ...json(ApiError) },
    ...errors,
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/instance/server/problems/retry'),
  tags: ['Instance'],
  security: secured,
  summary: 'Administrator only: runs every failed job of the open problems again.',
  responses: { 200: { description: 'How many were queued', ...json(RetriedProblems) }, ...errors },
});

// Projects -------------------------------------------------------------------

registry.registerPath({
  method: 'put',
  path: v1('/projects/{projectId}/pin'),
  tags: ['Projects'],
  security: secured,
  summary: 'Set the caller’s personal project pin. Requires project membership.',
  request: { params: idParam('projectId'), body: json(SetProjectPin) },
  responses: { 200: { description: 'Updated', ...json(Project) }, ...errors },
});

registry.registerPath({
  method: 'put',
  path: v1('/projects/{projectId}/group'),
  tags: ['Projects'],
  security: secured,
  summary: 'Put the project in one of the caller’s groups, or take it out. Requires membership.',
  description:
    'Groups are personal (decision 0056): this changes only how the caller sees the list. ' +
    'Another person’s group answers `not_found`.',
  request: { params: idParam('projectId'), body: json(SetProjectGroup) },
  responses: { 200: { description: 'Updated', ...json(Project) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/project-groups'),
  tags: ['Projects'],
  security: secured,
  summary: 'The caller’s project groups, in their order.',
  responses: {
    200: { description: 'Groups', ...json(z.object({ items: z.array(ProjectGroup) })) },
    ...errors,
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/project-groups'),
  tags: ['Projects'],
  security: secured,
  summary: 'Create a personal project group, last in the caller’s order.',
  description: 'Refused with `conflict` past MAX_PROJECT_GROUPS (200) groups.',
  request: { body: json(CreateProjectGroup) },
  responses: { 201: { description: 'Created', ...json(ProjectGroup) }, ...errors },
});
registry.registerPath({
  method: 'patch',
  path: v1('/project-groups/{groupId}'),
  tags: ['Projects'],
  security: secured,
  summary: 'Rename, recolour, move, fold or unfold one of the caller’s groups.',
  request: { params: idParam('groupId'), body: json(UpdateProjectGroup) },
  responses: { 200: { description: 'Updated', ...json(ProjectGroup) }, ...errors },
});
registry.registerPath({
  method: 'delete',
  path: v1('/project-groups/{groupId}'),
  tags: ['Projects'],
  security: secured,
  summary: 'Dissolve one of the caller’s groups. Its projects stay, outside any group.',
  request: { params: idParam('groupId') },
  responses: { 204: { description: 'Dissolved' }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/projects/{projectId}/export-settings'),
  tags: ['Projects'],
  security: secured,
  summary: 'Shared PDF and image export settings of the project, with its logo.',
  description:
    'Anyone with a role on the project or on one of its boards can read them. A project that ' +
    'never saved settings answers the defaults, with `updatedAt` null.',
  request: { params: idParam('projectId') },
  responses: { 200: { description: 'Export settings', ...json(ExportSettings) }, ...errors },
});
registry.registerPath({
  method: 'patch',
  path: v1('/projects/{projectId}/export-settings'),
  tags: ['Projects'],
  security: secured,
  summary: 'Change some export settings or the logo. Requires the editor role on the project.',
  description:
    'Fields left out keep their value. The logo is a ready image asset of the same project, ' +
    'PNG or JPEG of at most 512 KiB; anything else is refused with `bad_request`. A replaced ' +
    'logo asset is deleted when no board, version, cover or pick uses it.',
  request: { params: idParam('projectId'), body: json(UpdateExportSettings) },
  responses: { 200: { description: 'Updated', ...json(ExportSettings) }, ...errors },
});

registry.registerPath({
  method: 'get',
  path: v1('/projects'),
  tags: ['Projects'],
  security: secured,
  request: { query: PageQuery.extend({ archived: z.enum(['true', 'false']).optional() }) },
  responses: {
    200: { description: 'Projects the user can see', ...json(page(Project)) },
    400: errors[400],
    401: errors[401],
    403: errors[403],
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/projects'),
  tags: ['Projects'],
  security: secured,
  summary: 'Create a project with its root board. The creator becomes owner.',
  description:
    'Refused with 403 (details: ProjectCreationDenied) when the caller cannot create projects ' +
    '(User.canCreateProjects).',
  request: { headers: idempotencyKeyHeader, body: json(CreateProject) },
  responses: {
    201: { description: 'Created', ...json(Project) },
    ...errors,
    409: { description: 'Idempotency-Key used with a different request', ...json(ApiError) },
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/projects/{projectId}'),
  tags: ['Projects'],
  security: secured,
  request: { params: idParam('projectId') },
  responses: { 200: { description: 'Project', ...json(Project) }, ...errors },
});
registry.registerPath({
  method: 'patch',
  path: v1('/projects/{projectId}'),
  tags: ['Projects'],
  security: secured,
  request: { params: idParam('projectId'), body: json(UpdateProject) },
  responses: { 200: { description: 'Updated', ...json(Project) }, ...errors },
});
registry.registerPath({
  method: 'delete',
  path: v1('/projects/{projectId}'),
  tags: ['Projects'],
  security: secured,
  summary: 'Delete a project and everything in it. Owners only.',
  request: { params: idParam('projectId') },
  responses: { 204: { description: 'Deleted' }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/projects/{projectId}/members'),
  tags: ['Projects'],
  security: secured,
  description:
    'In the order they joined. Without `limit` every member in one answer; with `limit`, pages ' +
    'to follow by `nextCursor` (servers with the `list-pages` capability).',
  request: { params: idParam('projectId'), query: ListPage },
  responses: {
    200: { description: 'Members', ...json(page(ProjectMember)) },
    ...errors,
  },
});
registry.registerPath({
  method: 'put',
  path: v1('/projects/{projectId}/members/{userId}'),
  tags: ['Projects'],
  security: secured,
  summary: 'Add a member or change a role.',
  description:
    'Editors can add people as editor, commenter or viewer. Changing the role of an existing ' +
    'member, setting or changing `expiresAt`, and anything about owners, is for owners. A ' +
    'project always keeps one owner, so owners never have an end date.',
  request: { params: z.object({ projectId: Id, userId: Id }), body: json(SetProjectMember) },
  responses: {
    200: { description: 'Member added or changed', ...json(ProjectMember) },
    ...errors,
    409: { description: 'A project needs at least one owner', ...json(ApiError) },
  },
});
registry.registerPath({
  method: 'delete',
  path: v1('/projects/{projectId}/members/{userId}'),
  tags: ['Projects'],
  security: secured,
  request: { params: z.object({ projectId: Id, userId: Id }) },
  responses: {
    204: { description: 'Removed' },
    ...errors,
    409: { description: 'A project needs at least one owner', ...json(ApiError) },
  },
});

// Boards ---------------------------------------------------------------------

registry.registerPath({
  method: 'get',
  path: v1('/projects/{projectId}/boards'),
  tags: ['Boards'],
  security: secured,
  summary: 'Every board of the project, flat. Build the tree from parentBoardId.',
  description:
    'Always the whole list today (`nextCursor` null): roles follow the tree. Follow a ' +
    '`nextCursor` that is not null.',
  request: { params: idParam('projectId') },
  responses: {
    200: { description: 'Boards', ...json(page(Board)) },
    ...errors,
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/projects/{projectId}/boards'),
  tags: ['Boards'],
  security: secured,
  request: {
    headers: idempotencyKeyHeader,
    params: idParam('projectId'),
    body: json(CreateBoard),
  },
  responses: {
    201: { description: 'Created', ...json(Board) },
    ...errors,
    409: { description: 'The project already has a Production board', ...json(ApiError) },
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/boards/{boardId}'),
  tags: ['Boards'],
  security: secured,
  summary: 'Board metadata. The content is the Yjs document, synced over the collab WebSocket.',
  request: { params: idParam('boardId') },
  responses: { 200: { description: 'Board', ...json(BoardDetail) }, ...errors },
});
registry.registerPath({
  method: 'patch',
  path: v1('/boards/{boardId}'),
  tags: ['Boards'],
  security: secured,
  description:
    'Editors of the board. A cover (`coverAssetId`) must be a picture of the project the caller ' +
    'may download: 400 otherwise, 403 without the download right (decision 0148).',
  request: { params: idParam('boardId'), body: json(UpdateBoard) },
  responses: { 200: { description: 'Updated', ...json(Board) }, ...errors },
});
registry.registerPath({
  method: 'delete',
  path: v1('/boards/{boardId}'),
  tags: ['Boards'],
  security: secured,
  summary: 'Move a board and its sub-boards to the trash. The root board cannot be deleted.',
  request: { params: idParam('boardId') },
  responses: { 204: { description: 'Deleted' }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/projects/{projectId}/trashed-boards'),
  tags: ['Boards'],
  security: secured,
  summary: 'Boards in the trash of a project, last deleted first.',
  description:
    'Project editors, without the boards where a grant gives them less. Boards deleted together ' +
    'are one item, the topmost; one deleted earlier on its own has its own. Always the whole ' +
    'list today: follow a `nextCursor` that is not null. Servers with the capability ' +
    '`trashed-boards` (decision 0154).',
  request: { params: idParam('projectId') },
  responses: {
    200: { description: 'Boards in the trash', ...json(page(TrashedBoard)) },
    ...errors,
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/boards/{boardId}/restore'),
  tags: ['Boards'],
  security: secured,
  summary: 'Bring a board back from the trash with the sub-boards deleted together with it.',
  description:
    'Project editors who are editors of the board. It goes back where it was, or under the root ' +
    'board when the board that held it is in the trash. A board that is not in the trash is ' +
    'answered as it is. Its card on a canvas is not put back. Servers with the capability ' +
    '`trashed-boards` (decision 0154).',
  request: { params: idParam('boardId') },
  responses: { 200: { description: 'Restored', ...json(Board) }, ...errors },
});

registry.registerPath({
  method: 'get',
  path: v1('/me/clip-boards'),
  tags: ['Boards'],
  security: secured,
  summary: 'Your confirmed clip destinations, most recently used first.',
  description:
    'At most 20 per user. Only boards the caller can currently edit are returned, checked before limit. Deleted boards, the Production board and archived projects are excluded. The first item is the last board. Independent of /me/recent-boards.',
  request: { query: ClipBoardQuery },
  responses: { 200: { description: 'Personal clip history', ...json(ClipBoards) }, ...errors },
});
registry.registerPath({
  method: 'delete',
  path: v1('/me/clip-boards/{boardId}'),
  tags: ['Boards'],
  security: secured,
  summary: 'Forget one personal clip destination, even without current board access.',
  request: { params: idParam('boardId') },
  responses: { 204: { description: 'Forgotten (also when already absent)' }, ...errors },
});

registry.registerPath({
  method: 'get',
  path: v1('/me/unsorted'),
  tags: ['Boards'],
  security: secured,
  summary: 'Boards you can edit whose unsorted tray holds cards, fullest first.',
  description:
    'For the Home on a phone: counts the cards waiting in the "Non ordinati" tray of each ' +
    'board of a project that is not archived, from the last stored document. At most 20 boards.',
  responses: { 200: { description: 'Unsorted cards', ...json(UnsortedSummary) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/me/recent-boards'),
  tags: ['Boards'],
  security: secured,
  summary: 'Boards you can open, most recently edited first.',
  description:
    'For the Home: boards of projects that are not archived, including boards shared with ' +
    'you, ordered by `editedAt`. Not paged; `limit` caps the list.',
  request: { query: RecentBoardQuery },
  responses: {
    200: {
      description: 'Boards',
      ...json(z.object({ items: z.array(RecentBoard), nextCursor: z.null() })),
    },
    400: errors[400],
    401: errors[401],
    403: errors[403],
  },
});

registry.registerPath({
  method: 'get',
  path: v1('/shared-boards'),
  tags: ['Boards'],
  security: secured,
  summary: 'Boards shared with you in projects you are not a member of.',
  description:
    'Only the top board of each shared subtree. Their projects are not listed by GET ' +
    '/projects; GET /projects/{projectId}/boards answers with the boards you can open. Always ' +
    'the whole list today (`nextCursor` null); follow a `nextCursor` that is not null.',
  responses: {
    200: { description: 'Boards', ...json(page(Board)) },
    401: errors[401],
    403: errors[403],
  },
});

registry.registerPath({
  method: 'get',
  path: v1('/boards/{boardId}/columns'),
  tags: ['Boards'],
  security: secured,
  summary: 'Columns of a board, to choose where a clip goes. Needs viewer.',
  description:
    'Read from the stored board document, so a column added seconds ago can be missing. ' +
    'Clipping still needs editor (see SearchHit.myRole and Board.myRole).',
  request: { params: idParam('boardId') },
  responses: { 200: { description: 'Columns', ...json(BoardColumns) }, ...errors },
});

// Sharing --------------------------------------------------------------------

registry.registerPath({
  method: 'get',
  path: v1('/boards/{boardId}/access'),
  tags: ['Sharing'],
  security: secured,
  summary: 'Everyone who can open the board, with their effective role and where it comes from.',
  description:
    'Roles come down from the project to its boards. A grant on a board replaces the ' +
    'inherited role (higher or lower) for that board and its sub-boards; the nearest grant ' +
    'wins. Needs at least viewer.',
  request: { params: idParam('boardId') },
  responses: { 200: { description: 'Access', ...json(BoardAccess) }, ...errors },
});
registry.registerPath({
  method: 'put',
  path: v1('/boards/{boardId}/grants/{userId}'),
  tags: ['Sharing'],
  security: secured,
  summary: 'Give someone a role on this board and its sub-boards.',
  description:
    'Needs editor on the board; the role can be at most your own, and you cannot change the ' +
    'access of someone whose role here is higher than yours. Not for the root board: use ' +
    'project members. `expiresAt` ends the grant at that time (decision 0041).',
  request: { params: z.object({ boardId: Id, userId: Id }), body: json(SetBoardGrant) },
  responses: { 200: { description: 'Granted', ...json(BoardAccessEntry) }, ...errors },
});
registry.registerPath({
  method: 'delete',
  path: v1('/boards/{boardId}/grants/{userId}'),
  tags: ['Sharing'],
  security: secured,
  summary: 'Remove a grant: the person goes back to the inherited role, or loses access.',
  request: { params: z.object({ boardId: Id, userId: Id }) },
  responses: { 204: { description: 'Removed' }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/invitations'),
  tags: ['Sharing'],
  security: secured,
  summary: 'Invitations still usable, for a project or a board (editors), or all (admins).',
  request: { query: InvitationQuery },
  responses: {
    200: { description: 'Invitations', ...json(z.object({ items: z.array(Invitation) })) },
    ...errors,
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/invitations'),
  tags: ['Sharing'],
  security: secured,
  summary: 'Invite someone to a project or a board, or (admins) to the instance.',
  description:
    'With the verified address of an existing account the role is given straight away. ' +
    'Otherwise, an unverified account included, an invitation is created and, when SMTP is ' +
    'configured, emailed; accepting it verifies the address. Signing up through an ' +
    'invitation works even when registration is `invite`.',
  request: { body: json(CreateInvitation) },
  responses: {
    200: { description: 'Existing verified account: role given', ...json(InvitationResult) },
    201: { description: 'Invitation created', ...json(InvitationResult) },
    ...errors,
    409: {
      description:
        'Already a member, already has an account, or an invitation for this email is pending',
      ...json(ApiError),
    },
    429: {
      description:
        'Too many invitations or invitation emails in the last hour, from this person or to ' +
        'this address; `Retry-After` says when to try again.',
      ...json(ApiError),
    },
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/invitations/{invitationId}/resend'),
  tags: ['Sharing'],
  security: secured,
  summary:
    'Send an email invitation again and push its expiry back. Each resend counts in the ' +
    'hourly invitation email budgets of the sender and of the address (429). When the email ' +
    'cannot be sent (503 `unavailable`), the earlier link keeps working.',
  request: { params: idParam('invitationId') },
  responses: {
    200: { description: 'Sent', ...json(Invitation) },
    ...errors,
    409: {
      description:
        'Cannot be sent again: not an unused email invitation, the access it offers has ended, ' +
        'its inviter can no longer give it, the instance cannot send email, or the invitation ' +
        'changed while it was being sent (the earlier link then stays).',
      ...json(ApiError),
    },
    429: { description: 'Too many requests', ...json(ApiError) },
  },
});
registry.registerPath({
  method: 'delete',
  path: v1('/invitations/{invitationId}'),
  tags: ['Sharing'],
  security: secured,
  summary: 'Revoke an invitation. Its link stops working at once.',
  request: { params: idParam('invitationId') },
  responses: { 204: { description: 'Revoked' }, ...errors },
});
const tokenParam = z.object({ token: z.string().min(16).max(128) });
registry.registerPath({
  method: 'get',
  path: v1('/invitations/by-token/{token}'),
  tags: ['Sharing'],
  security: [{}],
  summary: 'What an invitation link is for, shown before signing in. Rate limited.',
  request: { params: tokenParam },
  responses: {
    200: { description: 'Preview', ...json(InvitationPreview) },
    404: errors[404],
    429: { description: 'Too many requests', ...json(ApiError) },
    503: errors[503],
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/invitations/by-token/{token}/claim'),
  tags: ['Sharing'],
  security: [{}],
  summary: 'Remember the invitation in this browser, so the next sign-up can use it.',
  description:
    'Sets a short-lived cookie. A sign-up (email, Google or OIDC) while it is set is allowed ' +
    'in `invite` mode and accepts the invitation once the account exists.',
  request: { params: tokenParam },
  responses: { 204: { description: 'Claimed' }, 404: errors[404] },
});
registry.registerPath({
  method: 'post',
  path: v1('/invitations/by-token/{token}/accept'),
  tags: ['Sharing'],
  security: secured,
  summary: 'Accept an invitation with the signed-in account.',
  request: { params: tokenParam },
  responses: { 200: { description: 'Accepted', ...json(AcceptedInvitation) }, ...errors },
});

// Assets and uploads ----------------------------------------------------------

/** sendRanged: with S3_PUBLIC_REDIRECT, a browser (no bearer token) gets the bucket's link. */
const bucketRedirect = {
  302: {
    description:
      'With signed bucket links on (`S3_PUBLIC_REDIRECT`) and no bearer token: the file at a ' +
      'short-lived signed URL of the bucket. Clients with a token always get the bytes.',
    headers: {
      Location: {
        description: 'Signed URL of the file in the bucket',
        schema: { type: 'string' as const },
      },
    },
  },
};

registry.registerPath({
  method: 'post',
  path: v1('/uploads'),
  tags: ['Assets'],
  security: secured,
  summary: 'Start a resumable upload (tus 1.0). Continue with PATCH on the Location returned.',
  description:
    'tus creation endpoint. Send `Tus-Resumable: 1.0.0`, `Upload-Length` and `Upload-Metadata` ' +
    'with the base64 encoded fields of UploadMetadata. Every response about the upload, ' +
    'including this one, carries `Inkadra-Asset-Id`: the asset exists from the start with ' +
    'status `pending` and is processed once the last byte arrives. Needs `editor` on the ' +
    'project. Uploads left unfinished are removed after 24 hours.',
  request: {
    headers: z.object({
      'Tus-Resumable': z.literal('1.0.0'),
      'Upload-Length': z.string(),
      'Upload-Metadata': z.string().openapi({ description: 'tus metadata, see UploadMetadata' }),
    }),
  },
  responses: {
    201: { description: 'Upload created; Location header points to it' },
    ...errors,
    409: {
      description:
        'The clientAssetId names an upload that was deleted (ApiError, details.reason ' +
        '`client_asset_deleted`: send it with a new clientAssetId), or one used for another ' +
        'file (plain text).',
      content: {
        'application/json': { schema: ApiError },
        'text/plain': { schema: z.string() },
      },
    },
    413: {
      description:
        'Larger than UPLOAD_MAX_SIZE (plain text), or no space left for it: the body is then ' +
        'StorageFull as JSON. The space is checked again when the last byte arrives.',
      ...json(StorageFull),
    },
  },
});
const uploadParams = z.object({ uploadId: Id });
registry.registerPath({
  method: 'head',
  path: v1('/uploads/{uploadId}'),
  tags: ['Assets'],
  security: secured,
  summary: 'Offset of a resumable upload (tus 1.0), to resume after an interruption.',
  request: { params: uploadParams },
  responses: { 200: { description: '`Upload-Offset` and `Upload-Length` headers' }, ...errors },
});
registry.registerPath({
  method: 'patch',
  path: v1('/uploads/{uploadId}'),
  tags: ['Assets'],
  security: secured,
  summary: 'Append bytes at `Upload-Offset` (tus 1.0, `application/offset+octet-stream`).',
  request: { params: uploadParams },
  responses: { 204: { description: 'Bytes stored; new `Upload-Offset` header' }, ...errors },
});
registry.registerPath({
  method: 'delete',
  path: v1('/uploads/{uploadId}'),
  tags: ['Assets'],
  security: secured,
  summary: 'Cancel an unfinished upload (tus termination extension).',
  request: { params: uploadParams },
  responses: { 204: { description: 'Cancelled' }, ...errors },
});
registry.register('UploadMetadata', UploadMetadata);
registry.registerPath({
  method: 'get',
  path: v1('/assets/{assetId}'),
  tags: ['Assets'],
  security: secured,
  description:
    'Who may open a file, here and on every route under it (decision 0148): the best role the ' +
    'caller has on the boards of its project that show it (cards, pictures in notes, a cover), ' +
    'not in the trash. A file no board has shown yet goes by the board it was uploaded to; one ' +
    'only boards in the trash show, by the lower of the project role and the role there; other ' +
    'files by the project role; the export logo by any role in the project. Others get 404.',
  request: { params: idParam('assetId') },
  responses: { 200: { description: 'Asset', ...json(Asset) }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/assets/lookup'),
  tags: ['Assets'],
  security: secured,
  summary: 'The metadata of many assets at once, as `GET /assets/{assetId}` answers each.',
  description:
    'For a client opening a board with many files: one request instead of one per file. Each ' +
    'id is answered with the same rule as `GET /assets/{assetId}` (a role on a board that ' +
    'shows the file); ids that do not exist or that the caller cannot read are left out, ' +
    'never an error. Files still being processed are polled with ' +
    '`GET /assets/{assetId}` as before. Servers that answer advertise `asset-lookup` on ' +
    '`GET /instance/version`; an older server answers 404 `not_found`. At most 120 requests a ' +
    'minute per account.',
  request: { body: { required: true, ...json(AssetLookupQuery) } },
  responses: {
    200: { description: 'The readable assets among those asked', ...json(AssetLookup) },
    ...errors,
    400: {
      description: 'Invalid request: 0 or more than 200 ids, or an id that is not a UUID',
      ...json(ApiError),
    },
    413: { description: 'Body over 16 KiB', ...json(ApiError) },
    429: { description: 'Too many lookups: wait a minute', ...json(ApiError) },
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/assets/{assetId}/office/{part}'),
  tags: ['Assets'],
  security: secured,
  summary: 'Worker-generated Office preview: manifest.json or page-1.webp through page-50.webp.',
  description:
    'Requires access to the asset. No original is changed. 404 without a generated derivative.',
  request: { params: OfficePartParams, query: OfficePartQuery },
  responses: {
    200: {
      description: 'Office manifest or rendered page',
      content: {
        'application/json': { schema: OfficePreview },
        'image/webp': { schema: { type: 'string', format: 'binary' } },
      },
    },
    ...errors,
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/assets/{assetId}/file'),
  tags: ['Assets'],
  security: secured,
  summary: 'The original file. Supports `Range`; `?download=1` asks the browser to save it.',
  description:
    'Types a browser could run as a page (HTML, SVG, XML) are always sent as attachments, ' +
    'with a sandbox Content-Security-Policy.',
  request: {
    params: idParam('assetId'),
    query: z.object({ download: z.enum(['1']).optional() }),
  },
  responses: {
    200: { description: 'File' },
    206: { description: 'Part of the file' },
    ...errors,
    416: { description: 'Range not satisfiable' },
    ...bucketRedirect,
    304: { description: 'Not changed since If-None-Match' },
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/assets/{assetId}/frame'),
  tags: ['Assets'],
  security: secured,
  summary: 'Extract a PNG frame from the original video, at its original resolution (editors).',
  request: { params: idParam('assetId'), query: VideoFrameQuery },
  responses: {
    200: {
      description: 'Original video frame.',
      content: { 'image/png': { schema: z.string().openapi({ format: 'binary' }) } },
    },
    ...errors,
    429: { description: 'Too many requests', ...json(ApiError) },
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/assets/{assetId}/hls/master.m3u8'),
  tags: ['Assets'],
  security: secured,
  summary: 'HLS master playlist of a video (`Asset.playback.hls`, decision 0128).',
  description:
    'Generated per request from the rungs that are ready, with BANDWIDTH (peak), ' +
    'AVERAGE-BANDWIDTH, RESOLUTION, FRAME-RATE and CODECS; on servers with `video-live`, also ' +
    'the rungs encoded while watched. URIs are relative. `Cache-Control: private, no-cache`. ' +
    'Readable by every role that sees the asset; 404 while nothing plays.',
  request: { params: idParam('assetId') },
  responses: {
    200: {
      description: 'Playlist',
      content: { 'application/vnd.apple.mpegurl': { schema: z.string() } },
    },
    ...errors,
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/assets/{assetId}/hls/{name}.m3u8'),
  tags: ['Assets'],
  security: secured,
  summary: 'Byte-range HLS media playlist of one ready rung (`480`, `720`, `1080`, `2160`).',
  request: { params: z.object({ assetId: Id, name: VideoRung }) },
  responses: {
    200: {
      description: 'Playlist',
      content: { 'application/vnd.apple.mpegurl': { schema: z.string() } },
    },
    ...errors,
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/assets/{assetId}/hls/{name}.mp4'),
  tags: ['Assets'],
  security: secured,
  summary: 'The fragmented MP4 of one ready rung (`AssetRendition.url`). Supports `Range`.',
  description:
    'Plays on its own as well. Immutable: its URL carries the generation (`?v=`) that made it.',
  request: { params: z.object({ assetId: Id, name: VideoRung }) },
  responses: {
    200: { description: 'MP4 video', content: { 'video/mp4': { schema: z.string() } } },
    206: { description: 'Part of the file' },
    ...errors,
    ...bucketRedirect,
    304: { description: 'Not changed since If-None-Match' },
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/assets/{assetId}/proxy'),
  tags: ['Assets'],
  security: secured,
  summary: 'The playable copy of a video or audio file, when `Asset.proxy.status` is `ready`.',
  description:
    'Made by the worker for videos browsers do not play (ProRes, MKV, AVI, MXF, HEVC), as ' +
    'H.264/AAC MP4, and for audio files not every browser plays (Ogg, Opus, WebM, AIFF), as ' +
    'AAC M4A. Supports `Range`. Readable by every role that sees the asset; the original ' +
    'stays at `/assets/{assetId}/file`. 404 while there is none.',
  request: { params: idParam('assetId') },
  responses: {
    200: {
      description: 'MP4 video or M4A audio',
      content: {
        'video/mp4': { schema: z.string() },
        'audio/mp4': { schema: z.string() },
      },
    },
    206: { description: 'Part of the file' },
    ...errors,
    ...bucketRedirect,
    304: { description: 'Not changed since If-None-Match' },
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/assets/{assetId}/waveform'),
  tags: ['Assets'],
  security: secured,
  summary: 'The waveform of an audio file, when `Asset.waveformUrl` is set.',
  description:
    'Peaks the worker read once with ffmpeg. Readable by every role that sees the asset. ' +
    '404 while there is none.',
  request: { params: idParam('assetId') },
  responses: {
    200: { description: 'Peaks', ...json(AudioWaveform) },
    ...errors,
    304: { description: 'Not changed since If-None-Match' },
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/assets/{assetId}/variants/{size}'),
  tags: ['Assets'],
  security: secured,
  summary: 'A WebP thumbnail, without any metadata of the original.',
  description:
    'The poster by default. With `?animated=1`, the moving copy of a GIF or an animated ' +
    'WebP, when `Asset.animated` says the worker wrote one: 404 otherwise.',
  request: { params: VariantParams, query: VariantQuery },
  responses: {
    200: { description: 'WebP image', content: { 'image/webp': { schema: z.string() } } },
    ...errors,
    304: { description: 'Not changed since If-None-Match' },
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/link-previews'),
  tags: ['Assets'],
  security: secured,
  summary: 'Read title, description and image of a public web page, for a link card.',
  description:
    'The server fetches the page itself, only over http(s) on public addresses, with a size ' +
    'and time limit. Needs `editor` on the project. The image becomes an asset of the project.',
  request: { body: json(CreateLinkPreview) },
  responses: {
    200: { description: 'Preview', ...json(LinkPreview) },
    ...errors,
    400: { description: 'Invalid address, or the page could not be fetched', ...json(ApiError) },
  },
});

registry.registerPath({
  method: 'post',
  path: v1('/map-search'),
  tags: ['Assets'],
  security: secured,
  summary: 'Suggest up to five places for a typed address without creating map images.',
  description:
    'Needs editor access to the project or supplied board and an administrator-configured ' +
    'Nominatim-compatible geocoder (Instance.maps.geocoding). The query is sent to that ' +
    'provider. An empty list means no matches; an unavailable geocoder returns an error. ' +
    'Clients should debounce requests and discard stale answers. Rate limited per person.',
  request: { body: json(SearchMapPlaces) },
  responses: {
    200: { description: 'Place suggestions', ...json(MapSearchResults) },
    ...errors,
  },
});

registry.registerPath({
  method: 'post',
  path: v1('/map-previews'),
  tags: ['Assets'],
  security: secured,
  summary: 'Find a place from a map link or an address, with a map picture, for a map card.',
  description:
    'Coordinates come from the link itself; a short link (`maps.app.goo.gl`) is followed like a ' +
    'link preview, and an address goes to the geocoder of the instance when it has one ' +
    '(Instance.maps.geocoding). With maps on, the server composites the tiles around the place ' +
    'into one picture, an image asset of the project, so viewers never contact the tile server ' +
    '(decision 0053). Needs `editor` on the project.',
  request: { body: json(CreateMapPreview) },
  responses: {
    200: { description: 'Preview', ...json(MapPreview) },
    ...errors,
  },
});

/** Path of the map tile routes, as documented; the server checks it with MapTileParams. */
const tilePath = {
  z: z.int().min(1).max(19),
  x: z.int().min(0).openapi({ description: 'From 0 to 2^z − 1.' }),
  y: z.int().min(0).openapi({ description: 'From 0 to 2^z − 1.' }),
};
const tile = {
  200: {
    description: 'The tile, as the tile server sent it (PNG, JPEG or WebP)',
    content: { 'image/png': { schema: z.string() } },
  },
};
registry.registerPath({
  method: 'get',
  path: v1('/map-tiles/{z}/{x}/{y}'),
  tags: ['Assets'],
  security: secured,
  summary: 'A map tile for an interactive map card, fetched by the server.',
  description:
    'The server fetches the tile from the tile server of the instance (MAP_TILE_URL), through ' +
    'the queue and cache of map pictures, so browsers never contact it (decision 0053). 404 ' +
    'when maps are off (Instance.maps.enabled) or the tile server has no such tile; 429 past ' +
    '600 tiles a minute per person, or when the queue is too long (`Retry-After`).',
  request: { params: z.object(tilePath), query: MapTileQuery },
  responses: { ...tile, ...errors },
});

// Search ---------------------------------------------------------------------

registry.registerPath({
  method: 'get',
  path: v1('/search'),
  tags: ['Search'],
  security: secured,
  summary: 'Find projects, boards and cards the caller can open.',
  description:
    'Matches parts of words without case, in titles, notes, captions, to-dos, shot data, tags ' +
    'and file names. Only boards the caller can read are searched. Card content comes from an ' +
    'index of the board documents, updated a few seconds after each edit.',
  request: { query: SearchQuery },
  responses: { 200: { description: 'Results, best first', ...json(SearchResult) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/projects/{projectId}/cast-appearances'),
  tags: ['Search'],
  security: secured,
  summary: 'Where each name of a frame cast appears in a project.',
  description:
    'Counts frames and lists scene numbers per name, from the boards the caller can read, for ' +
    'the scenes of a character card. Names are compared without case.',
  request: { params: z.object({ projectId: Id }), query: CastAppearancesQuery },
  responses: {
    200: { description: 'Names and scenes', ...json(CastAppearances) },
    ...errors,
    429: { description: 'Too many requests', ...json(ApiError) },
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/projects/{projectId}/plan-kit'),
  tags: ['Search'],
  security: secured,
  summary: 'The configured lights and cameras of the set plans of a project.',
  description:
    'Derived on each request from the plans of the boards the caller can read: each light with ' +
    'a make, power, gel, stand, colour temperature or modifiers, and each named camera, once.',
  request: { params: z.object({ projectId: Id }), query: PlanKitQuery },
  responses: {
    200: { description: 'Lights and cameras', ...json(PlanKit) },
    ...errors,
    429: { description: 'Too many requests', ...json(ApiError) },
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/projects/{projectId}/tags'),
  tags: ['Search'],
  security: secured,
  summary: 'Tags used on the cards of a project, most used first.',
  description:
    'Counts only the boards the caller can read, with the same rule as /search: when board ' +
    'grants limit someone to some boards of a project, tags of the other boards stay hidden.',
  request: { params: idParam('projectId') },
  responses: {
    200: { description: 'Tags', ...json(z.object({ items: z.array(TagCount) })) },
    ...errors,
  },
});

// Set plan sheet (decision 0122) ---------------------------------------------

const planSheetParams = z.object({ boardId: Id, planId: Id });
const planSheetHeaders = z.object({
  ETag: z.string().openapi({ description: 'Send it back as `If-None-Match` to get 304.' }),
  'Content-Disposition': z
    .string()
    .openapi({ description: 'Always `attachment`, with the file name the web export uses.' }),
  'Cache-Control': z.string().openapi({ example: 'private, no-cache' }),
});
const planSheetIfNoneMatch = z.object({
  'If-None-Match': z.string().optional().openapi({ description: 'The last ETag received.' }),
});
const planSheetOk = {
  200: {
    description: 'The sheet, one A4 landscape page per setup',
    headers: planSheetHeaders,
    content: { 'application/pdf': { schema: z.string().openapi({ format: 'binary' }) } },
  },
  304: {
    description: 'Not changed since If-None-Match',
    headers: planSheetHeaders.pick({ ETag: true, 'Cache-Control': true }),
  },
};
const planSheetTooMany = {
  429: {
    description:
      'More than 10 sheets a minute by this person or guest, or the server is busy with other ' +
      'sheets (`rate_limited` with `details.reason: "busy"`). Wait `Retry-After` seconds.',
    headers: z.object({ 'Retry-After': z.string().openapi({ example: '5' }) }),
    ...json(ApiError),
  },
};
const planSheetAbout =
  ' Unknown query parameters are ignored. Rendered from the stored board, which may be up to ' +
  '10 s behind the live one. Only on servers that advertise the capability `plan-sheet-pdf`; ' +
  'older ones answer 404.';

registry.registerPath({
  method: 'get',
  path: v1('/boards/{boardId}/plans/{planId}/sheet'),
  tags: ['Boards'],
  security: secured,
  summary: 'The set plan sheet as a PDF, as the web exports it.',
  description:
    'For the viewer role or above. `audience=team` (the default) prints every card and ' +
    '"Day N" from the schedule; `client` prints the client copy.' +
    planSheetAbout,
  request: { params: planSheetParams, query: PlanSheetQuery, headers: planSheetIfNoneMatch },
  responses: {
    ...planSheetOk,
    400: {
      description:
        'Invalid query (unknown part or language), or more than 20 setups with `setups=all` ' +
        '(checked after reading the board; the message says to export with `setups=this`)',
      ...json(ApiError),
    },
    401: errors[401],
    404: {
      description: 'No role on the board, no such plan, or not a set plan',
      ...json(ApiError),
    },
    ...planSheetTooMany,
    403: errors[403],
  },
});

// Comments -------------------------------------------------------------------

const commentParams = z.object({ commentId: Id });
const tooMany = { 429: { description: 'Too many requests', ...json(ApiError) } };
const realtime =
  ' Open boards are told with the stateless collab message `{"type":"comments"}` (BoardNotice ' +
  'in @inkadra/doc-schema) and fetch again.';

registry.registerPath({
  method: 'get',
  path: v1('/boards/{boardId}/comments'),
  tags: ['Comments'],
  security: secured,
  summary: 'Comment threads of a board and its cards, newest first.',
  description:
    'Needs viewer. Threads are ordered by when they were started (newest first, then by id), ' +
    'so the cursor never skips or repeats a thread while people reply. Each thread comes with ' +
    'its latest replies and `replyCount`; earlier replies come from ' +
    '`GET /comments/{commentId}/replies`.',
  request: { params: idParam('boardId'), query: CommentQuery },
  responses: { 200: { description: 'Threads', ...json(page(CommentThread)) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/boards/{boardId}/comment-counts'),
  tags: ['Comments'],
  security: secured,
  summary: 'Open and resolved threads per card, for the badges on the canvas.',
  description: 'Needs viewer.',
  request: { params: idParam('boardId') },
  responses: { 200: { description: 'Counts', ...json(CommentCounts) }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/boards/{boardId}/comments'),
  tags: ['Comments'],
  security: secured,
  summary: 'Start a thread on the board or a card, or reply to one.',
  description:
    'Needs commenter. Mentions of people who cannot read the board are dropped; the others, ' +
    'the authors of the thread and the creator of the card are notified. A reply must belong ' +
    'to a thread of the same board.' +
    realtime,
  request: {
    headers: idempotencyKeyHeader,
    params: idParam('boardId'),
    body: json(CreateComment),
  },
  responses: { 201: { description: 'Created', ...json(CommentSchema) }, ...errors, ...tooMany },
});
registry.registerPath({
  method: 'get',
  path: v1('/comments/{commentId}/replies'),
  tags: ['Comments'],
  security: secured,
  summary: 'Every reply of a thread, oldest first. Needs viewer.',
  request: { params: commentParams, query: ReplyQuery },
  responses: { 200: { description: 'Replies', ...json(page(CommentSchema)) }, ...errors },
});
registry.registerPath({
  method: 'patch',
  path: v1('/comments/{commentId}'),
  tags: ['Comments'],
  security: secured,
  summary: 'Edit your own comment.',
  description: 'Newly mentioned people are notified; people already mentioned are not.',
  request: { params: commentParams, body: json(UpdateComment) },
  responses: {
    200: { description: 'Updated', ...json(CommentSchema) },
    ...errors,
    429: { description: 'Too many requests', ...json(ApiError) },
  },
});
registry.registerPath({
  method: 'delete',
  path: v1('/comments/{commentId}'),
  tags: ['Comments'],
  security: secured,
  summary: 'Delete a comment: your own, or any as editor or owner of the board.',
  description:
    'A thread start with replies stays as an empty placeholder (`deletedAt`); anything else ' +
    'is removed.',
  request: { params: commentParams },
  responses: { 204: { description: 'Deleted' }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/comments/{commentId}/resolve'),
  tags: ['Comments'],
  security: secured,
  summary: 'Mark a thread resolved. Needs commenter; only for the first comment of a thread.',
  request: { params: commentParams },
  responses: { 200: { description: 'Resolved', ...json(CommentThread) }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/comments/{commentId}/reopen'),
  tags: ['Comments'],
  security: secured,
  summary: 'Open a resolved thread again. Needs commenter.',
  request: { params: commentParams },
  responses: { 200: { description: 'Reopened', ...json(CommentThread) }, ...errors },
});

registry.registerPath({
  method: 'post',
  path: v1('/comments/{commentId}/read'),
  tags: ['Comments'],
  security: secured,
  summary: 'Mark a thread read for you. Opening it does this.',
  description:
    'Per person: it changes nothing for others and sends no realtime message. Replies are ' +
    'accepted too and mean their thread.',
  request: { params: commentParams },
  responses: { 204: { description: 'Marked' }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/comments/{commentId}/unread'),
  tags: ['Comments'],
  security: secured,
  summary: 'Mark a thread unread for you, until you open it again.',
  request: { params: commentParams },
  responses: { 204: { description: 'Marked' }, ...errors },
});
const reactionParams = z.object({ commentId: Id, emoji: ReactionEmoji });
registry.registerPath({
  method: 'put',
  path: v1('/comments/{commentId}/reactions/{emoji}'),
  tags: ['Comments'],
  security: secured,
  summary: 'React to a comment or reply with one of 👍 ❤️ ✅ ❓. Needs commenter.',
  description: 'Idempotent. Returns the reactions now on the comment.' + realtime,
  request: { params: reactionParams },
  responses: { 200: { description: 'Reactions', ...json(Reactions) }, ...errors },
});
registry.registerPath({
  method: 'delete',
  path: v1('/comments/{commentId}/reactions/{emoji}'),
  tags: ['Comments'],
  security: secured,
  summary: 'Take back your reaction to a comment or reply.',
  description: 'Idempotent. Returns the reactions now on the comment.' + realtime,
  request: { params: reactionParams },
  responses: { 200: { description: 'Reactions', ...json(Reactions) }, ...errors },
});
const elementReactionParams = z.object({
  boardId: Id,
  elementId: ElementRef,
  emoji: ReactionEmoji,
});
registry.registerPath({
  method: 'get',
  path: v1('/boards/{boardId}/reactions'),
  tags: ['Comments'],
  security: secured,
  summary: 'Quick reactions on the cards of a board.',
  description:
    'Reactions are stored with the review data, not in the board document. Open boards are ' +
    'told with the stateless collab message `{"type":"review"}` and fetch again.',
  request: { params: idParam('boardId') },
  responses: { 200: { description: 'Reactions', ...json(ElementReactions) }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/boards/{boardId}/element-data/move'),
  tags: ['Comments'],
  security: secured,
  summary: 'Move what the server keeps about some cards to the board they were copied to.',
  description:
    'For cards moved to another board of the same project with the same ids (decision 0140: ' +
    'scenes moving into a storyboard). Comments with their replies, reactions and read marks, ' +
    'reactions on the cards, review statuses and their history, guest picks, notifications ' +
    'about the cards, the shooting-day blocks that point at them, and the crew rows that play ' +
    'them (character cards, `element-data-move-crew`) follow the cards to ' +
    '`toBoardId`, in one transaction; nothing is copied or deleted. From then on, comments, ' +
    'reactions, reviews and picks about those cards on the source board answer 404 `not_found` ' +
    '(a move back lifts it). Days of boards in the trash are left as they are. Needs editor on both ' +
    'boards, and on the board of each shooting day it changes. Safe to retry: what is no longer ' +
    'on the source board is not moved again, and a retry of a done move answers zeros. Moving ' +
    'back is the same call the other way. 409 `conflict` when the other board already holds ' +
    'data about one of these cards (nothing moved). Servers that answer advertise ' +
    '`element-data-move` on `GET /instance/version`; an older server answers 404 `not_found`. ' +
    'Open boards on both sides are told with the stateless collab messages ' +
    '`{"type":"comments"}` and `{"type":"review"}` and fetch again.',
  request: { params: idParam('boardId'), body: { required: true, ...json(MoveElementData) } },
  responses: {
    200: { description: 'How many rows followed the cards', ...json(ElementDataMoved) },
    ...errors,
    400: {
      description:
        'Invalid request: no ids, too many, an id twice, the same board, or a board of another ' +
        'project',
      ...json(ApiError),
    },
    409: {
      description:
        'The other board already holds data about one of these cards. With details.reason ' +
        '`crew_character_there`, a crew row already plays one of these character cards there ' +
        '(details.elementIds); nothing moved. Only cards the source board keeps data about ' +
        'are checked, so a retried move succeeds.',
      ...json(ApiError),
    },
  },
});
registry.registerPath({
  method: 'put',
  path: v1('/boards/{boardId}/elements/{elementId}/reactions/{emoji}'),
  tags: ['Comments'],
  security: secured,
  summary: 'React to a card with one of 👍 ❤️ ✅ ❓. Needs commenter.',
  description: 'Idempotent. Returns the reactions now on the card.',
  request: { params: elementReactionParams },
  responses: { 200: { description: 'Reactions', ...json(Reactions) }, ...errors },
});
registry.registerPath({
  method: 'delete',
  path: v1('/boards/{boardId}/elements/{elementId}/reactions/{emoji}'),
  tags: ['Comments'],
  security: secured,
  summary: 'Take back your reaction to a card.',
  description: 'Idempotent. Returns the reactions now on the card.',
  request: { params: elementReactionParams },
  responses: { 200: { description: 'Reactions', ...json(Reactions) }, ...errors },
});

// Reviews --------------------------------------------------------------------

const elementParams = z.object({ boardId: Id, elementId: ElementRef });

registry.registerPath({
  method: 'get',
  path: v1('/boards/{boardId}/reviews'),
  tags: ['Reviews'],
  security: secured,
  summary: 'Review status of the cards of a board (cards still `none` are left out).',
  description:
    'Needs viewer. For each card, the most recent change among the team’s status and the ' +
    'decisions of guests of every link, with who made it (a withdrawn guest decision does ' +
    'not count). Open boards are told about changes with the stateless collab message ' +
    '`{"type":"review"}`.',
  request: { params: idParam('boardId') },
  responses: { 200: { description: 'Reviews', ...json(BoardReviews) }, ...errors },
});
registry.registerPath({
  method: 'put',
  path: v1('/boards/{boardId}/elements/{elementId}/review'),
  tags: ['Reviews'],
  security: secured,
  summary: 'Set the team’s review status of a card. Needs commenter.',
  description:
    'Every change is kept in the history. It replaces the team’s status only: decisions of ' +
    'guests stay in the history and on their link, and a more recent change wins on each ' +
    'link. The creator of the card and whoever asked for the ' +
    'review are notified. The card must exist in the stored board document.' +
    ' Open boards are told with the stateless collab message `{"type":"review"}`.',
  request: { params: elementParams, body: json(SetElementReview) },
  responses: {
    200: { description: 'Set', ...json(ElementReview) },
    ...errors,
    429: { description: 'Too many requests', ...json(ApiError) },
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/boards/{boardId}/elements/{elementId}/review/history'),
  tags: ['Reviews'],
  security: secured,
  summary: 'Every change of the review status of a card, newest first. Needs viewer.',
  description: 'Changes of the team’s status and of the decisions of every link.',
  request: { params: elementParams, query: ReviewHistoryQuery },
  responses: { 200: { description: 'History', ...json(page(ElementReviewEvent)) }, ...errors },
});

// Notifications --------------------------------------------------------------

registry.registerPath({
  method: 'get',
  path: v1('/me/notifications'),
  tags: ['Notifications'],
  security: secured,
  summary: 'Notifications of the signed-in person, newest first.',
  description:
    'Notifications about boards the person can no longer open are left out, checked with the ' +
    'same rules as the board itself; a page can therefore be short or empty with a ' +
    '`nextCursor`. They are kept 90 days.',
  request: { query: NotificationQuery },
  responses: {
    200: { description: 'Notifications', ...json(page(Notification)) },
    401: errors[401],
    400: errors[400],
    403: errors[403],
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/me/notifications/unread-count'),
  tags: ['Notifications'],
  security: secured,
  summary: 'Number for the badge. Cheap enough to poll every minute.',
  description: 'Counts only what the list would show: the same access filter applies.',
  responses: {
    200: { description: 'Count', ...json(UnreadCount) },
    401: errors[401],
    403: errors[403],
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/me/notifications/{notificationId}/read'),
  tags: ['Notifications'],
  security: secured,
  request: { params: idParam('notificationId') },
  responses: { 204: { description: 'Marked read' }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/me/notifications/{notificationId}/unread'),
  tags: ['Notifications'],
  security: secured,
  request: { params: idParam('notificationId') },
  responses: { 204: { description: 'Marked unread' }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/me/notifications/read-all'),
  tags: ['Notifications'],
  security: secured,
  request: { body: json(MarkAllRead) },
  responses: { 200: { description: 'Marked read', ...json(UnreadCount) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/me/notification-preferences'),
  tags: ['Notifications'],
  security: secured,
  responses: {
    200: { description: 'Preferences', ...json(NotificationPreferences) },
    401: errors[401],
    403: errors[403],
  },
});
registry.registerPath({
  method: 'patch',
  path: v1('/me/notification-preferences'),
  tags: ['Notifications'],
  security: secured,
  request: { body: json(UpdateNotificationPreferences) },
  responses: { 200: { description: 'Updated', ...json(NotificationPreferences) }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/me/preferences'),
  tags: ['Users'],
  security: secured,
  summary: 'Personal preferences (#302), with defaults for what was never set.',
  responses: {
    200: { description: 'Preferences', ...json(UserPreferences) },
    401: errors[401],
    403: errors[403],
  },
});
registry.registerPath({
  method: 'patch',
  path: v1('/me/preferences'),
  tags: ['Users'],
  security: secured,
  request: { body: json(UpdateUserPreferences) },
  responses: { 200: { description: 'Updated', ...json(UserPreferences) }, ...errors },
});

// Share links (managed by editors and owners) ---------------------------------

const linkParams = z.object({ linkId: Id });

registry.registerPath({
  method: 'get',
  path: v1('/boards/{boardId}/share-links'),
  tags: ['Share links'],
  security: secured,
  summary: 'Share links of a board, revoked and expired ones included. Needs editor.',
  request: { params: idParam('boardId') },
  responses: {
    200: { description: 'Links', ...json(z.object({ items: z.array(ShareLink) })) },
    ...errors,
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/boards/{boardId}/share-links'),
  tags: ['Share links'],
  security: secured,
  summary: 'Create a link for people without an account. Needs editor.',
  description:
    'Each person can create 50 share links an hour. The link acts for its creator: guests see ' +
    'only boards where the creator has at least editor at the time of each request, and the ' +
    'link is `suspended` while the creator lacks it on the board of the link.',
  request: { params: idParam('boardId'), body: json(CreateShareLink) },
  responses: {
    201: { description: 'Created', ...json(ShareLink) },
    ...errors,
    429: { description: 'Too many requests', ...json(ApiError) },
  },
});
registry.registerPath({
  method: 'patch',
  path: v1('/share-links/{linkId}'),
  tags: ['Share links'],
  security: secured,
  summary: 'Change a link. Needs editor on its board; takes effect for open guest pages at once.',
  request: { params: linkParams, body: json(UpdateShareLink) },
  responses: {
    200: { description: 'Updated', ...json(ShareLink) },
    ...errors,
    409: { description: 'A revoked link cannot be changed', ...json(ApiError) },
  },
});
registry.registerPath({
  method: 'delete',
  path: v1('/share-links/{linkId}'),
  tags: ['Share links'],
  security: secured,
  summary: 'Revoke a link. It stops working at once; comments and picks of its guests stay.',
  request: { params: linkParams },
  responses: { 204: { description: 'Revoked' }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/share-links/{linkId}/picks'),
  tags: ['Share links'],
  security: secured,
  summary: 'Proofing results: picks, rejections and stars of every guest of the link.',
  description: 'Needs editor on the board of the link.',
  request: { params: linkParams },
  responses: { 200: { description: 'Picks', ...json(ShareLinkPicks) }, ...errors },
});

// Guests (no account: share link and guest cookie) ------------------------------

const shareTokenParam = z.object({ token: z.string().min(16).max(128) });
const guest: Array<Record<string, string[]>> = [{ guest: [] }];
registry.registerComponent('securitySchemes', 'guest', {
  type: 'apiKey',
  in: 'cookie',
  name: 'inkadra.guest',
  description:
    'Guest session of one share link, set by POST /guest/links/{linkId}/session with ' +
    '`Path=/api/v1/guest/links/{linkId}`, HttpOnly, SameSite=Lax and Max-Age of 30 days, ' +
    'renewed while the guest is active. Over HTTPS its name carries the `__Secure-` prefix. ' +
    'Every write request under /api/v1/guest/, with or without this cookie (opening a ' +
    'session included), must come from the instance itself: `Origin` must equal the origin ' +
    'of PUBLIC_URL or, without `Origin`, `Sec-Fetch-Site` must be `same-origin`; otherwise ' +
    '403.',
});
const guestErrors = {
  400: errors[400],
  401: { description: 'No guest session, or it expired (details: GuestDenied)', ...json(ApiError) },
  403: {
    description:
      'Link expired, revoked or suspended, password changed, role too low, or a cross-site ' +
      'write (GuestDenied)',
    ...json(ApiError),
  },
  404: {
    description: 'Not found, or not visible to guests of this link (hidden cards included)',
    ...json(ApiError),
  },
};
const guestWriteErrors = { ...guestErrors, ...tooMany };
registry.register('GuestDenied', GuestDenied);
registry.register('ProjectCreationDenied', ProjectCreationDenied);
const guestBoardParams = z.object({ linkId: Id, boardId: Id });
const guestElementParams = guestBoardParams.extend({ elementId: ElementRef });
const guestCommentParams = z.object({ linkId: Id, commentId: Id });
const guestReactionParams = z.object({ linkId: Id, commentId: Id, emoji: ReactionEmoji });

registry.registerPath({
  method: 'get',
  path: v1('/guest/by-token/{token}'),
  tags: ['Guests'],
  security: [{}],
  summary: 'What a share link is for, shown before entering a name or password. Rate limited.',
  description:
    'Revoked, expired and suspended links answer 403 with GuestDenied only. While a password ' +
    'is needed, the board, the sender, the role and the expiry are left out.',
  request: { params: shareTokenParam },
  responses: {
    200: { description: 'Preview', ...json(ShareLinkPreview) },
    403: { description: 'Link expired, revoked or suspended (GuestDenied)', ...json(ApiError) },
    404: errors[404],
    ...tooMany,
    400: errors[400],
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/guest/links/{linkId}/session'),
  tags: ['Guests'],
  security: [{}, ...guest],
  summary: 'Open the link as a guest: checks the token and password, sets the guest cookie.',
  description:
    'The token is in the body and the path is under the cookie path, so the browser sends ' +
    'back the cookie of an earlier visit: if it belongs to a guest of this link, even with an ' +
    'expired session, that guest is reused (comments and picks stay theirs) and the cookie ' +
    'token is replaced. Otherwise a new guest is created. A token of another link is a 404. ' +
    'Rate limited per link and address: wrong passwords, and new guests without a cookie. ' +
    'Like every guest write, a cross-site request is a 403 even without a cookie, so another ' +
    'site cannot open a session in the visitor’s browser.',
  request: { params: linkParams, body: json(CreateGuestSession) },
  responses: {
    200: { description: 'Guest session', ...json(GuestSession) },
    ...guestWriteErrors,
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/guest/links/{linkId}/session'),
  tags: ['Guests'],
  security: guest,
  summary: 'The guest session and the boards it can open.',
  request: { params: linkParams },
  responses: { 200: { description: 'Guest session', ...json(GuestSession) }, ...guestErrors },
});
registry.registerPath({
  method: 'patch',
  path: v1('/guest/links/{linkId}/session'),
  tags: ['Guests'],
  security: guest,
  summary: 'Set the name of the guest.',
  request: { params: linkParams, body: json(UpdateGuestSession) },
  responses: { 200: { description: 'Updated', ...json(GuestSession) }, ...guestWriteErrors },
});
registry.registerPath({
  method: 'delete',
  path: v1('/guest/links/{linkId}/session'),
  tags: ['Guests'],
  security: guest,
  summary: 'Leave: ends the session and clears the guest cookie.',
  request: { params: linkParams },
  responses: { 204: { description: 'Left' }, ...guestErrors },
});
registry.registerPath({
  method: 'get',
  path: v1('/guest/links/{linkId}/boards/{boardId}'),
  tags: ['Guests'],
  security: guest,
  summary: 'Read-only snapshot of a board, filtered for guests.',
  description:
    'Rendered by the server from the stored document: cards hidden from guests and their ' +
    'children are left out, and so are arrows attached to them and board cards of boards ' +
    'outside the link. Reviews, comment counts, picks and files are filtered the same way. ' +
    'Files are listed only as guest URLs. Send `If-None-Match` with the last `version` to ' +
    'poll cheaply (304).',
  request: { params: guestBoardParams },
  responses: {
    200: { description: 'Snapshot', ...json(GuestBoardSnapshot) },
    304: { description: 'Not changed since If-None-Match' },
    ...guestErrors,
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/guest/links/{linkId}/boards/{boardId}/versions'),
  tags: ['Guests'],
  security: guest,
  summary: 'Named versions of a storyboard, to compare a shot before and after. For guest_approve.',
  description:
    'The newest named versions of the board with their frames, shaped like the snapshot and ' +
    'cut down to frames guests of this link see both in the version and now: no other card, ' +
    'no hidden frame and no field outside the guest allow list. Pictures not in the snapshot ' +
    'are listed in `assets` as thumbnails of a version. From API 0.10.0 (decision 0074).',
  request: { params: guestBoardParams },
  responses: { 200: { description: 'Versions', ...json(GuestVersions) }, ...guestErrors },
});
registry.registerPath({
  method: 'get',
  path: v1(
    '/guest/links/{linkId}/boards/{boardId}/versions/{versionId}/assets/{assetId}/variants/{size}',
  ),
  tags: ['Guests'],
  security: guest,
  summary: 'A WebP thumbnail of a frame picture of a named version. For guest_approve.',
  description:
    'Only for the picture of a frame listed by GET …/versions for this version; a version of ' +
    'another board, one no longer among the newest, or any other file is a 404.',
  request: {
    params: z.object({
      linkId: Id,
      boardId: Id,
      versionId: Id,
      assetId: Id,
      size: ThumbnailSize,
    }),
    query: VariantQuery,
  },
  responses: {
    200: { description: 'WebP image', content: { 'image/webp': { schema: z.string() } } },
    ...guestErrors,
    304: { description: 'Not changed since If-None-Match' },
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/guest/links/{linkId}/boards/{boardId}/review-summary'),
  tags: ['Guests'],
  security: guest,
  summary: 'Send the team a summary of the review of this board. For guest_approve.',
  description:
    'Decisions are saved one at a time with PUT …/review; this only tells the person who made ' +
    'the link (`review_submitted` notification) and answers the counts of this link on the ' +
    'board. Idempotent: without a decision changed since the last summary, or without any ' +
    'decision, nobody is notified and `sent` is false. Needs a name; counted as a guest write.',
  request: { params: guestBoardParams },
  responses: {
    200: { description: 'Summary', ...json(GuestReviewSummary) },
    ...guestWriteErrors,
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/guest/links/{linkId}/assets/{assetId}/variants/{size}'),
  tags: ['Guests'],
  security: guest,
  summary: 'A WebP thumbnail of a file shown on one of the boards of the link.',
  description:
    'Only for files referenced by an element visible to guests on a board of the link, or ' +
    'the cover of such a board; checked on every request. `?animated=1` asks for the moving ' +
    'copy of a GIF or animated WebP, when `GuestAsset.animated` says there is one.',
  request: {
    params: z.object({ linkId: Id, assetId: Id, size: ThumbnailSize }),
    query: VariantQuery,
  },
  responses: {
    200: { description: 'WebP image', content: { 'image/webp': { schema: z.string() } } },
    ...guestErrors,
    304: { description: 'Not changed since If-None-Match' },
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/guest/links/{linkId}/map-tiles/{z}/{x}/{y}'),
  tags: ['Guests'],
  security: guest,
  summary: 'A map tile for the interactive map cards of the link.',
  description:
    'As GET /map-tiles/{z}/{x}/{y}, for any guest of the link while GuestSession.maps is set; ' +
    'the 600 tiles a minute are counted per guest.',
  request: { params: z.object({ linkId: Id, ...tilePath }), query: MapTileQuery },
  responses: { ...tile, ...guestErrors },
});
registry.registerPath({
  method: 'get',
  path: v1('/guest/links/{linkId}/boards/{boardId}/plans/{planId}/sheet'),
  tags: ['Guests'],
  security: guest,
  summary: 'The set plan sheet of a board of the link as a PDF: always the client copy.',
  description:
    'Only cards visible to guests of the link, never "Day N"; no `audience` parameter.' +
    planSheetAbout,
  request: {
    params: z.object({ linkId: Id, boardId: Id, planId: Id }),
    query: GuestPlanSheetQuery,
    headers: planSheetIfNoneMatch,
  },
  responses: {
    ...planSheetOk,
    400: {
      description:
        'Invalid query (unknown part or language), or more than 20 setups with `setups=all` ' +
        '(checked after reading the board; the message says to export with `setups=this`)',
      ...json(ApiError),
    },
    401: guestErrors[401],
    403: {
      description:
        'A password is needed again, or the link expired, was revoked or is suspended ' +
        '(GuestDenied)',
      ...json(ApiError),
    },
    404: {
      description: 'No such board or plan on the link, or the plan is hidden from guests',
      ...json(ApiError),
    },
    ...planSheetTooMany,
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/guest/links/{linkId}/assets/{assetId}/file'),
  tags: ['Guests'],
  security: guest,
  summary: 'The original file, only when the link allows downloads. Always an attachment.',
  description:
    'Only for files referenced by an element visible to guests on a board of the link (board ' +
    'covers are never served as originals); checked on every request.',
  request: { params: z.object({ linkId: Id, assetId: Id }) },
  responses: {
    200: { description: 'File' },
    206: { description: 'Part of the file' },
    ...guestErrors,
    416: { description: 'Range not satisfiable' },
    304: { description: 'Not changed since If-None-Match' },
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/guest/links/{linkId}/assets/{assetId}/hls/{file}'),
  tags: ['Guests'],
  security: guest,
  summary: 'The HLS playlists and files of a video of the link (`GuestAsset.playback`).',
  description:
    'The same files as `/assets/{assetId}/hls/{file}` (`master.m3u8`, `{name}.m3u8`, ' +
    '`{name}.mp4`), for videos shown on the boards of the link, whatever `allowDownload` ' +
    'says (decision 0128): streaming a reduced copy is not downloading the original. Checked ' +
    'on every request, `Cache-Control: private`.',
  request: { params: z.object({ linkId: Id, assetId: Id, file: z.string() }) },
  responses: {
    200: { description: 'Playlist or video' },
    206: { description: 'Part of the video' },
    ...guestErrors,
    302: {
      ...bucketRedirect[302],
      description:
        'Only for a stored `{name}.mp4` and only when the link allows downloads, with signed ' +
        'bucket links on (`S3_PUBLIC_REDIRECT`): the file at a short-lived signed URL. With ' +
        '`allowDownload: false` the guest gets the file from the server; playlists never redirect.',
    },
    304: { description: 'Not changed since If-None-Match' },
  },
});
// Rungs encoded while watched (decision 0128), for members and for the guests of a link.
const LiveSegmentNotReady = z
  .object({ code: z.literal('unavailable'), message: z.string() })
  .openapi('LiveSegmentNotReady', {
    description:
      'Legacy body of the 503 of a live HLS file not ready in time: `{ code, message }` ' +
      'without the `error` wrapper of ApiError. Players read the status and `Retry-After`.',
  });
for (const prefix of ['/assets/{assetId}', '/guest/links/{linkId}/assets/{assetId}']) {
  const forGuests = prefix.startsWith('/guest/');
  const shared = {
    tags: [forGuests ? 'Guests' : 'Assets'],
    security: forGuests ? guest : secured,
    request: {
      params: z.object({
        ...(forGuests ? { linkId: Id } : {}),
        assetId: Id,
        name: VideoRung,
      }),
    },
  };
  const failures = forGuests ? guestErrors : errors;
  const notReady =
    'Past the viewing limits or not encoded in time: 503 with `Retry-After`, the player ' +
    'retries, then keeps to the stored rungs.';
  const segmentFailures = {
    ...failures,
    503: {
      description:
        'Not ready yet (LiveSegmentNotReady, a legacy body that is not ApiError), or the ' +
        'database is unavailable (ApiError); retry after `Retry-After` seconds',
      ...json(z.union([LiveSegmentNotReady, ApiError])),
    },
  };
  registry.registerPath({
    ...shared,
    method: 'get',
    path: v1(`${prefix}/hls/live/{name}.m3u8`),
    summary: 'Media playlist of a rung encoded while watched (`video-live`).',
    responses: {
      200: {
        description: 'Playlist; `Cache-Control: private, no-store`',
        content: { 'application/vnd.apple.mpegurl': { schema: z.string() } },
      },
      ...failures,
    },
  });
  registry.registerPath({
    ...shared,
    method: 'get',
    path: v1(`${prefix}/hls/live/{name}/init.mp4`),
    summary: 'Initialization segment of a rung encoded while watched.',
    description: notReady,
    responses: {
      200: { description: 'MP4 header', content: { 'video/mp4': { schema: z.string() } } },
      ...segmentFailures,
    },
  });
  registry.registerPath({
    ...shared,
    method: 'get',
    path: v1(`${prefix}/hls/live/{name}/seg-{segment}.m4s`),
    summary: 'One media segment of a rung encoded while watched.',
    description: notReady,
    request: {
      params: shared.request.params.extend({ segment: z.string().regex(/^\d{1,6}$/) }),
    },
    responses: {
      200: {
        description: 'Media segment',
        content: { 'video/iso.segment': { schema: z.string() } },
      },
      ...segmentFailures,
    },
  });
}

registry.registerPath({
  method: 'get',
  path: v1('/guest/links/{linkId}/assets/{assetId}/stream'),
  tags: ['Guests'],
  security: guest,
  summary: 'An audio file of the link, to play inline. Supports `Range`.',
  description:
    'For the asset named by `meta.animaticAudio` of a storyboard of the link (decision ' +
    '0046) and for audio cards of its boards, whatever `allowDownload` says; checked on ' +
    'every request. Sent inline, without a filename, with `Cache-Control: private, ' +
    'no-store`; as the AAC copy when the server made one.',
  request: { params: z.object({ linkId: Id, assetId: Id }) },
  responses: {
    200: { description: 'Audio' },
    206: { description: 'Part of the audio' },
    ...guestErrors,
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/guest/links/{linkId}/assets/{assetId}/waveform'),
  tags: ['Guests'],
  security: guest,
  summary: 'The waveform of an audio card of the link (`GuestAsset.waveformUrl`).',
  request: { params: z.object({ linkId: Id, assetId: Id }) },
  responses: {
    200: { description: 'Peaks', ...json(AudioWaveform) },
    ...guestErrors,
    304: { description: 'Not changed since If-None-Match' },
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/guest/links/{linkId}/boards/{boardId}/comments'),
  tags: ['Guests'],
  security: guest,
  summary: 'Threads this guest can read. For guest_comment and guest_approve.',
  description:
    '`everyone` threads that are either for every link (written by the team) or for this ' +
    'link, about the board or a card visible to guests; replies written by guests of other ' +
    'links are left out. Same order and cursor as the team list.',
  request: { params: guestBoardParams, query: CommentQuery },
  responses: {
    200: { description: 'Threads', ...json(page(GuestCommentThread)) },
    ...guestErrors,
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/guest/links/{linkId}/comments/{commentId}/replies'),
  tags: ['Guests'],
  security: guest,
  summary: 'Every reply of a thread this guest can read, oldest first.',
  request: { params: guestCommentParams, query: ReplyQuery },
  responses: { 200: { description: 'Replies', ...json(page(GuestComment)) }, ...guestErrors },
});
registry.registerPath({
  method: 'post',
  path: v1('/guest/links/{linkId}/boards/{boardId}/comments'),
  tags: ['Guests'],
  security: guest,
  summary: 'Comment as a guest. Needs a name; mentions are not available to guests.',
  description:
    'The thread is `everyone` and belongs to this link: guests of other links never see it. ' +
    'A card hidden from guests, or a reply to a thread this guest cannot read (a `team` ' +
    'thread, or one of another link), is a 404. Rate limited per guest and per link.',
  request: { params: guestBoardParams, body: json(GuestCreateComment) },
  responses: { 201: { description: 'Created', ...json(GuestComment) }, ...guestWriteErrors },
});
registry.registerPath({
  method: 'patch',
  path: v1('/guest/links/{linkId}/comments/{commentId}'),
  tags: ['Guests'],
  security: guest,
  summary: 'Edit a comment this guest wrote, on a board the guest can still open.',
  request: { params: guestCommentParams, body: json(GuestUpdateComment) },
  responses: { 200: { description: 'Updated', ...json(GuestComment) }, ...guestWriteErrors },
});
registry.registerPath({
  method: 'delete',
  path: v1('/guest/links/{linkId}/comments/{commentId}'),
  tags: ['Guests'],
  security: guest,
  summary: 'Delete a comment this guest wrote, on a board the guest can still open.',
  request: { params: guestCommentParams },
  responses: { 204: { description: 'Deleted' }, ...guestWriteErrors },
});
registry.registerPath({
  method: 'put',
  path: v1('/guest/links/{linkId}/comments/{commentId}/reactions/{emoji}'),
  tags: ['Guests'],
  security: guest,
  summary: 'React to a comment this guest can read, under their name. For guest_comment.',
  request: { params: guestReactionParams },
  responses: { 200: { description: 'Reactions', ...json(Reactions) }, ...guestWriteErrors },
});
registry.registerPath({
  method: 'delete',
  path: v1('/guest/links/{linkId}/comments/{commentId}/reactions/{emoji}'),
  tags: ['Guests'],
  security: guest,
  summary: 'Take back this guest’s reaction to a comment.',
  request: { params: guestReactionParams },
  responses: { 200: { description: 'Reactions', ...json(Reactions) }, ...guestWriteErrors },
});
registry.registerPath({
  method: 'put',
  path: v1('/guest/links/{linkId}/boards/{boardId}/elements/{elementId}/review'),
  tags: ['Guests'],
  security: guest,
  summary: 'Approve a card or ask for changes, or withdraw your decision. For guest_approve.',
  description:
    'Needs a name. Sets the decision of this link: guests of other links never see it, and ' +
    'it replaces the decision of any other guest of this link. `in_review` and unknown values ' +
    'are a 400. `none` withdraws a decision and is allowed only when the status this guest ' +
    'sees was set by them, otherwise 403. The answer is what the guest sees afterwards: after ' +
    'a withdrawal, the team’s status (or `none` by this guest when the team never set one). ' +
    'A card hidden from guests is a 404.',
  request: { params: guestElementParams, body: json(GuestSetElementReview) },
  responses: {
    200: { description: 'Set', ...json(GuestElementReview) },
    ...guestWriteErrors,
    403: {
      description:
        'As for every guest request, or `none` sent when the status this guest sees was not ' +
        'set by them',
      ...json(ApiError),
    },
  },
});
registry.registerPath({
  method: 'put',
  path: v1('/guest/links/{linkId}/boards/{boardId}/elements/{elementId}/pick'),
  tags: ['Guests'],
  security: guest,
  summary: 'Pick, reject or star a picture, when the link has proofing. Needs a name.',
  description:
    'Pictures are image cards and storyboard frames with a picture. Any other card is a 400; ' +
    'a card hidden from guests is a 404.',
  request: { params: guestElementParams, body: json(SetPick) },
  responses: { 200: { description: 'Saved', ...json(GuestPick) }, ...guestWriteErrors },
});

// Versions -------------------------------------------------------------------

const versionParams = z.object({ boardId: Id, versionId: Id });
const versionConflict = (what: string) => ({
  409: { description: `${what} (details: BoardVersionConflict)`, ...json(ApiError) },
});
registry.register('BoardVersionConflict', BoardVersionConflict);

registry.registerPath({
  method: 'get',
  path: v1('/boards/{boardId}/versions'),
  tags: ['Versions'],
  security: secured,
  summary: 'Saved versions of a board, newest first. Needs editor.',
  request: { params: idParam('boardId'), query: BoardVersionQuery },
  responses: { 200: { description: 'Versions', ...json(page(BoardVersion)) }, ...errors },
});
registry.registerPath({
  method: 'post',
  path: v1('/boards/{boardId}/versions'),
  tags: ['Versions'],
  security: secured,
  summary: 'Save the current state of the board under a name. Needs editor.',
  description:
    'A board keeps at most 100 named versions (409 beyond; delete or let one go first), and ' +
    'each person can save 20 an hour. Open boards are told with the stateless collab ' +
    'message `{"type":"versions","versionId":"0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a10"}`.',
  request: { params: idParam('boardId'), body: json(CreateBoardVersion) },
  responses: {
    201: { description: 'Saved', ...json(BoardVersion) },
    ...errors,
    ...versionConflict('The board keeps 100 named versions already (`named_versions_limit`)'),
    ...tooMany,
    ...outcome,
  },
});
registry.registerPath({
  method: 'get',
  path: v1('/boards/{boardId}/versions/{versionId}'),
  tags: ['Versions'],
  security: secured,
  summary: 'One version of a board, e.g. to name the one just restored. Needs editor.',
  request: { params: versionParams },
  responses: { 200: { description: 'Version', ...json(BoardVersion) }, ...errors },
});
registry.registerPath({
  method: 'patch',
  path: v1('/boards/{boardId}/versions/{versionId}'),
  tags: ['Versions'],
  security: secured,
  summary: 'Rename a version, or name an automatic one so it is kept. Needs editor.',
  description:
    'Open boards are told with the stateless collab message `{"type":"versions","versionId":"0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a10"}`.',
  request: { params: versionParams, body: json(UpdateBoardVersion) },
  responses: {
    200: { description: 'Updated', ...json(BoardVersion) },
    ...errors,
    ...versionConflict(
      'Naming an automatic version while the board keeps 100 named ones (`named_versions_limit`)',
    ),
  },
});
registry.registerPath({
  method: 'delete',
  path: v1('/boards/{boardId}/versions/{versionId}'),
  tags: ['Versions'],
  security: secured,
  summary: 'Delete a version of any kind. Needs editor.',
  description:
    'Automatic and restore versions also go away by themselves with retention; deleting one ' +
    'only does it sooner. Open boards are told with the stateless collab message ' +
    '`{"type":"versions","versionId":"0193f0a4-6c1e-7b9a-9c51-2b1f6f5f2a10"}`.',
  request: { params: versionParams },
  responses: { 204: { description: 'Deleted' }, ...errors },
});
registry.registerPath({
  method: 'get',
  path: v1('/boards/{boardId}/versions/{versionId}/state'),
  tags: ['Versions'],
  security: secured,
  summary: 'The version as a Yjs update, to preview it read-only in the editor. Needs editor.',
  description:
    'Migrated to the current document schema. Apply it to an empty Y.Doc; it never syncs with ' +
    'the live board.',
  request: { params: versionParams },
  responses: {
    200: {
      description: 'Yjs update',
      content: { 'application/octet-stream': { schema: z.string().openapi({ format: 'binary' }) } },
    },
    ...errors,
    ...versionConflict('Saved by a newer Inkadra (`newer_schema`)'),
  },
});
registry.registerPath({
  method: 'post',
  path: v1('/boards/{boardId}/versions/{versionId}/restore'),
  tags: ['Versions'],
  security: secured,
  summary: 'Bring the board back to a version, as a new change. Needs editor.',
  description:
    'The current state is saved first as a `restore` version. The content of the version is ' +
    'then written on top of the live document where it is live, as clips are (decision ' +
    '0014), so open boards follow without a reload ' +
    '(they also get the stateless collab message `{"type":"restored"}`). Comments, reviews ' +
    'and picks are not touched. Cards present both now and in the version keep their current ' +
    '`guestHidden`, so a restore never shows guests a card hidden since.',
  request: { params: versionParams },
  responses: {
    200: { description: 'Restored', ...json(RestoredBoardVersion) },
    ...errors,
    ...versionConflict('Saved by a newer Inkadra (`newer_schema`)'),
    ...tooMany,
    ...outcome,
  },
});

registry.registerPath({
  method: 'get',
  path: v1('/boards/{boardId}/restores'),
  tags: ['Versions'],
  security: secured,
  summary: 'The last restores of a board, newest first. Needs viewer; details need editor.',
  description:
    'For a client that edited the board offline and finds `meta.restores` changed (decision ' +
    '0109): who restored it and to which version, as the version was named at the restore ' +
    '(decision 0112). Below editor, who and which version are null, as the versions list is ' +
    'out of reach. Servers that keep this list advertise `board-restore-history`.',
  request: { params: idParam('boardId'), query: BoardRestoreQuery },
  responses: { 200: { description: 'Restores', ...json(BoardRestores) }, ...errors },
});

registry.registerPath({
  method: 'post',
  path: v1('/boards/{boardId}/writers'),
  tags: ['Versions'],
  security: secured,
  summary: 'Who wrote under some Yjs client ids of a board. Needs viewer.',
  description:
    'For a client that finds a field changed by someone else while it edited offline: the ' +
    'winning item’s `id.client` and `id.clock` name the account and about when (decision ' +
    '0120). The server records the id per authenticated socket when it stores the board, so ' +
    'a write of the last few seconds reads as `unknown` until then; retry for a few seconds. ' +
    'Removed members are named; deleted accounts read `deleted`. Guests and share links have ' +
    'no route. Servers that answer advertise `board-writers` on `GET /instance/version`: check ' +
    'it before calling, and without it show the change without a name. An older server ' +
    'answers 404 with error code `not_found`, the same as for a board the caller has no role ' +
    'on, so only the capability tells “not supported” apart; 5xx and network errors mean ' +
    'the lookup failed, try again later. At most 60 requests a minute per account.',
  request: { params: idParam('boardId'), body: { required: true, ...json(BoardWritersQuery) } },
  responses: {
    200: { description: 'One answer per lookup, in order', ...json(BoardWriters) },
    ...errors,
    400: {
      description: 'Invalid request: 0 or more than 50 items, or an id out of range',
      ...json(ApiError),
    },
    404: { description: 'No role on the board, or it does not exist', ...json(ApiError) },
    ...tooMany,
  },
});

// Clip -----------------------------------------------------------------------

registry.registerPath({
  method: 'post',
  path: v1('/clip'),
  tags: ['Clip'],
  security: secured,
  summary: 'Save an image, a link or a text to a board, from the clipper or the share sheet.',
  description:
    'JSON for links and texts, a form (`multipart/form-data`) for a file. The form has the ' +
    'fields of ClipRequest as text parts, `tags` repeated once per tag (`tags[]` is also ' +
    'read), and one `file` part. `boardId` must come before `file`: access is checked before ' +
    'the file is stored, and a file sent first, or a second file, is refused with 400. Empty ' +
    'fields count as missing. Each person can clip 30 times a minute. With an image or other file the ' +
    '`note` becomes the caption.',
  request: {
    body: {
      content: {
        'application/json': { schema: ClipRequest },
        'multipart/form-data': {
          schema: z.object({
            boardId: Id.openapi({ description: 'Before `file`.' }),
            columnId: z.string().optional(),
            url: z.url().optional(),
            text: z.string().optional(),
            sourceUrl: z.url().optional(),
            note: z.string().optional(),
            tags: z.array(z.string()).optional().openapi({
              description: 'One `tags` part per tag.',
            }),
            title: z.string().optional(),
            file: z.string().openapi({ format: 'binary' }),
          }),
          encoding: { tags: { style: 'form', explode: true } },
        },
      },
    },
  },
  responses: {
    201: { description: 'Card created', ...json(ClipResult) },
    ...errors,
    400: {
      description:
        'Invalid request; also a board that takes no clips: the Production board, or any board ' +
        'of an archived project',
      ...json(ApiError),
    },
    409: {
      description: 'The board is at its size limit (BOARD_MAX_ELEMENTS, BOARD_MAX_STATE_BYTES)',
      ...json(ApiError),
    },
    413: {
      description: 'File larger than the instance limit (Instance.limits)',
      ...json(ApiError),
    },
    ...tooMany,
    ...outcome,
  },
});

/** The registered operations with their Zod schemas: server tests check every answer against them. */
export function apiOperations() {
  return registry.definitions.flatMap((d) => (d.type === 'route' ? [d.route] : []));
}

export function buildOpenApiDocument() {
  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'Inkadra API',
      version: API_VERSION,
      license: { name: 'AGPL-3.0-only', identifier: 'AGPL-3.0-only' },
      description:
        'REST API of a self-hosted Inkadra server. Board content is not here: it is a Yjs ' +
        'document synced over the WebSocket at /collab (see @inkadra/doc-schema).',
    },
    servers: [{ url: '/' }],
    tags: [
      { name: 'Instance' },
      { name: 'Feedback' },
      { name: 'Auth' },
      { name: 'Users' },
      { name: 'Projects' },
      { name: 'Boards' },
      { name: 'Sharing' },
      { name: 'Assets' },
      { name: 'Search' },
      { name: 'Comments' },
      { name: 'Reviews' },
      { name: 'Notifications' },
      { name: 'Share links' },
      { name: 'Guests' },
      { name: 'Versions' },
      { name: 'Clip' },
      { name: 'Schedule' },
      { name: 'Transfers' },
    ],
  });
}

registry.registerPath({
  method: 'get',
  path: v1('/projects/{projectId}/board-counts'),
  tags: ['Boards'],
  security: secured,
  summary: 'Element and frame counts of the project boards the caller can open.',
  request: { params: z.object({ projectId: Id }) },
  responses: { 200: { description: 'Board counts', ...json(BoardCounts) }, ...errors },
});

registry.registerPath({
  method: 'get',
  path: v1('/projects/{projectId}/schedule-sources'),
  tags: ['Schedule'],
  security: secured,
  summary:
    'Read-only copy of the cards a schedule reads from the requested storyboards the caller can ' +
    "open; capability 'schedule-sources'.",
  request: { params: z.object({ projectId: Id }), query: ScheduleSourcesQuery },
  responses: { 200: { description: 'Schedule sources', ...json(ScheduleSources) }, ...errors },
});

registry.registerPath({
  method: 'get',
  path: v1('/boards/{boardId}/preview'),
  tags: ['Boards'],
  security: secured,
  summary: 'Authorized compact preview of the last persisted board; excludes full document data.',
  request: { params: z.object({ boardId: Id }) },
  responses: {
    200: { description: 'Board preview', ...json(BoardPreview) },
    ...errors,
    304: { description: 'Not changed since If-None-Match' },
  },
});
