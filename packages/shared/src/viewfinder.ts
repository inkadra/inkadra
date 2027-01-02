// SPDX-License-Identifier: MPL-2.0
import { ElementRef } from './comments.ts';
import { Id, orNull, PageQuery, page, z } from './common.ts';

/**
 * Viewfinder photos, camera packages and lens checks (decision 0158).
 *
 * Capability on `GET /instance/version` of servers that answer these routes. Without it they are
 * 404 and a client keeps its viewfinder on the device.
 */
export const VIEWFINDER_CAPABILITY = 'viewfinder';
/** A 409 with this `details.reason` refuses one package too many. */
export const CAMERA_PACKAGE_LIMIT = 'camera_package_limit';
export const CAMERA_PACKAGES_MAX = 50;
/** A 400 with this `details.reason`: the scene's board is not in the project. Send the photo without it. */
export const PHOTO_SCENE_MISSING = 'photo_scene_missing';
/** A 409 with this `details.reason`: the file is a photo already. */
export const PHOTO_EXISTS = 'photo_exists';
/** A 409 with this `details.reason`: this person has checked that many phone cameras already. */
export const LENS_CHECK_LIMIT = 'lens_check_limit';
export const LENS_CHECKS_MAX = 50;

const Name = z.string().trim().min(1).max(120);
const Millimetres = z.number().min(1).max(200);
const Focal = z.number().min(1).max(5000);
const Revision = z.number().int().min(1);
const Angle = z.number().gt(0).lt(180);

/**
 * The sizes are kept beside the names, so a package typed by hand works like one from the
 * catalogue and a later correction of the catalogue never changes what was framed.
 */
export const CameraChoice = z
  .strictObject({
    id: z.string().min(1).max(80).nullable().openapi({
      description: 'The camera in the catalogue of `packages/shared`; null when typed by hand.',
    }),
    name: Name,
    mode: z.strictObject({ name: Name, width: Millimetres, height: Millimetres }).openapi({
      description: 'The recording mode and its area of the sensor in millimetres.',
    }),
  })
  .openapi('CameraChoice');
export type CameraChoice = z.infer<typeof CameraChoice>;

const optics = {
  camera: CameraChoice,
  squeeze: z.number().min(1).max(3).openapi({ description: '1 spherical, 2 for a 2x anamorphic.' }),
  reducer: z.number().min(0.3).max(1).openapi({ description: '1 without a focal reducer.' }),
  frameLine: z.number().min(0.2).max(5).nullable().openapi({
    description: 'Width over height of the finished picture; null for the whole recorded area.',
  }),
};

export const ViewfinderGuide = z.enum(['thirds', 'centre', 'safe', '9:16', '4:5']);
export type ViewfinderGuide = z.infer<typeof ViewfinderGuide>;

export const CameraPackageSettings = z
  .strictObject({
    ...optics,
    lenses: z
      .array(z.strictObject({ name: z.string().trim().max(120), focal: Focal }))
      .max(100)
      .openapi({ description: 'Prime lenses; `name` is the series, or blank.' }),
    zooms: z
      .array(
        z
          .strictObject({ name: z.string().trim().max(120), min: Focal, max: Focal })
          .refine((zoom) => zoom.min < zoom.max, { message: 'A zoom goes from short to long.' }),
      )
      .max(20),
    guides: z.array(ViewfinderGuide).max(ViewfinderGuide.options.length),
  })
  .openapi('CameraPackageSettings');
export type CameraPackageSettings = z.infer<typeof CameraPackageSettings>;

export const CameraPackageInput = z
  .strictObject({ name: Name, settings: CameraPackageSettings })
  .openapi('CameraPackageInput');
export type CameraPackageInput = z.infer<typeof CameraPackageInput>;
export const UpdateCameraPackage = z
  .strictObject({
    name: Name.optional(),
    settings: CameraPackageSettings.optional(),
    revision: Revision,
  })
  .openapi('UpdateCameraPackage');
export type UpdateCameraPackage = z.infer<typeof UpdateCameraPackage>;

const row = {
  id: Id,
  projectId: Id,
  createdBy: Id.nullable().openapi({ description: 'Null once that account is gone.' }),
  importedAuthor: z.string().nullable().openapi({
    description: 'After a project import: who made it on the server it came from.',
  }),
  revision: Revision,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
};
export const CameraPackage = z
  .strictObject({ ...CameraPackageInput.shape, ...row })
  .openapi('CameraPackage');
export type CameraPackage = z.infer<typeof CameraPackage>;
export const CameraPackages = z
  .object({ items: z.array(CameraPackage), nextCursor: z.null() })
  .openapi('CameraPackages');
export type CameraPackages = z.infer<typeof CameraPackages>;

export const ViewfinderPhotoSettings = z
  .strictObject({
    ...optics,
    focal: Focal,
    angleOfView: z.strictObject({ horizontal: Angle, vertical: Angle }).openapi({
      description: 'Inside the frame line, in degrees.',
    }),
    heading: z.number().min(0).lt(360).nullable().openapi({
      description: 'Where the camera looked, in degrees clockwise from north.',
    }),
    tilt: z.number().min(-90).max(90).nullable().openapi({
      description: 'Degrees above the horizon; negative looking down.',
    }),
    phoneModel: z.string().trim().max(120).nullable(),
    lensChecked: z.boolean().openapi({
      description: 'The angle of the phone camera was checked, not only stated by the phone.',
    }),
    swept: z.boolean().openapi({ description: 'Joined from several shots, wider than the phone.' }),
  })
  .openapi('ViewfinderPhotoSettings');
export type ViewfinderPhotoSettings = z.infer<typeof ViewfinderPhotoSettings>;

export const PhotoScene = z
  .strictObject({ boardId: Id, elementId: ElementRef })
  .openapi('PhotoScene');
export type PhotoScene = z.infer<typeof PhotoScene>;
export const PhotoLocation = z
  .strictObject({
    lat: z.number().min(-90).max(90),
    lon: z.number().min(-180).max(180),
    accuracy: z.number().min(0).max(100_000).nullable().openapi({ description: 'In metres.' }),
  })
  .openapi('PhotoLocation');
export type PhotoLocation = z.infer<typeof PhotoLocation>;

const Note = z.string().max(4000);
export const ViewfinderPhotoInput = z
  .strictObject({
    assetId: Id.openapi({
      description: 'An image or video this person uploaded to the project, without a board.',
    }),
    scene: orNull(PhotoScene),
    settings: ViewfinderPhotoSettings,
    note: Note,
    takenAt: z.iso.datetime(),
    location: orNull(PhotoLocation).openapi({
      description: 'Dropped, and the photo saved, while the project does not keep locations.',
    }),
  })
  .openapi('ViewfinderPhotoInput');
export type ViewfinderPhotoInput = z.infer<typeof ViewfinderPhotoInput>;
export const UpdateViewfinderPhoto = z
  .strictObject({
    scene: orNull(PhotoScene).optional(),
    note: Note.optional(),
    location: orNull(PhotoLocation).optional().openapi({
      description: 'Null removes it. Dropped while the project does not keep locations.',
    }),
    revision: Revision,
  })
  .openapi('UpdateViewfinderPhoto');
export type UpdateViewfinderPhoto = z.infer<typeof UpdateViewfinderPhoto>;
export const ViewfinderPhoto = z
  .strictObject({
    ...ViewfinderPhotoInput.shape,
    location: orNull(PhotoLocation).openapi({
      description: 'Project members only; null while the project does not keep locations.',
    }),
    kind: z.enum(['image', 'video']).openapi({ description: 'What the file is.' }),
    ...row,
  })
  .openapi('ViewfinderPhoto');
export type ViewfinderPhoto = z.infer<typeof ViewfinderPhoto>;
export const ViewfinderPhotos = page(ViewfinderPhoto).openapi('ViewfinderPhotos');
export type ViewfinderPhotos = z.infer<typeof ViewfinderPhotos>;
/** The photos of a project, newest first; of one scene with both `boardId` and `elementId`. */
export const ViewfinderPhotoQuery = z.object({
  ...PageQuery.shape,
  boardId: Id.optional(),
  elementId: ElementRef.optional(),
});

/** Whether the project keeps where its photos were taken; off until an owner turns it on. */
export const ViewfinderSetting = z
  .strictObject({
    location: z.boolean(),
    revision: z.number().int().min(0).openapi({ description: '0 until it is first changed.' }),
  })
  .openapi('ViewfinderSetting');
export type ViewfinderSetting = z.infer<typeof ViewfinderSetting>;
export const UpdateViewfinderSetting = z
  .strictObject({
    ...ViewfinderSetting.shape,
    eraseLocations: z.boolean().optional().openapi({
      description: 'With `location` off: also removes every stored position, for good.',
    }),
  })
  .refine((value) => !(value.location && value.eraseLocations), {
    message: 'Positions can only be erased while turning location off.',
  })
  .openapi('UpdateViewfinderSetting');
export type UpdateViewfinderSetting = z.infer<typeof UpdateViewfinderSetting>;

export const PhoneModel = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .openapi({ description: 'As the phone names its model.' });
const PhoneCamera = z.string().trim().min(1).max(80);
const PhoneAngle = z.number().min(5).max(175);
export const LensCheckInput = z
  .strictObject({
    camera: PhoneCamera.openapi({ description: 'Which camera of the phone, as the app names it.' }),
    fieldOfView: PhoneAngle.openapi({
      description:
        'Measured horizontal angle in degrees of the whole still picture of that camera: phone ' +
        'held sideways, zoom 1, no stabilisation, focused at 3 m or farther.',
    }),
    error: z.number().min(0).max(0.05).openapi({
      description: 'How far off the measure can be, as a share of the angle: 0.01 is 1%.',
    }),
  })
  .openapi('LensCheckInput');
export type LensCheckInput = z.infer<typeof LensCheckInput>;
/** The phone model is a query parameter: some names hold a slash. */
export const LensCheckQuery = z.object({ model: PhoneModel });
export const LensCheckRemoval = z.object({ model: PhoneModel, camera: PhoneCamera });
export const LensChecks = z
  .strictObject({
    own: z.array(z.strictObject({ ...LensCheckInput.shape, checkedAt: z.iso.datetime() })),
    shared: z.array(z.strictObject({ camera: PhoneCamera, fieldOfView: PhoneAngle })).openapi({
      description:
        'The median for each camera of the model that at least three other people of this server ' +
        'checked with close results. Use one only within 5% of what the phone states ' +
        '(`phoneFieldOfView`).',
    }),
  })
  .openapi('LensChecks');
export type LensChecks = z.infer<typeof LensChecks>;
