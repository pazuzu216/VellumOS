export const DEPLOYMENT_PROFILE_SCHEMA = "tsim-deployment-profile-v1";
export const DEPLOYMENT_PROFILE_VERSION = 1;

export type DeploymentProfileId = "vtt" | "general";
export type DeploymentFeature =
  | "vtt"
  | "dice"
  | "maps"
  | "rooms"
  | "media"
  | "files"
  | "apps";

export interface RuntimeDeploymentProfile {
  schema: typeof DEPLOYMENT_PROFILE_SCHEMA;
  version: typeof DEPLOYMENT_PROFILE_VERSION;
  id: DeploymentProfileId;
  label: string;
  description: string;
  defaultLaunchTarget: "vtt" | "vellumos";
  vttFocused: boolean;
  features: Record<DeploymentFeature, boolean>;
  roleLabels: {
    administrator: string;
    user: string;
  };
}

const VTT_PROFILE: RuntimeDeploymentProfile = {
  schema: DEPLOYMENT_PROFILE_SCHEMA,
  version: DEPLOYMENT_PROFILE_VERSION,
  id: "vtt",
  label: "VTT",
  description: "VellumOS with game lobby, dice, Maps and tabletop applications enabled.",
  defaultLaunchTarget: "vellumos",
  vttFocused: true,
  features: {
    vtt: true,
    dice: true,
    maps: true,
    rooms: true,
    media: true,
    files: true,
    apps: true,
  },
  roleLabels: {
    administrator: "GM",
    user: "Player",
  },
};

const GENERAL_PROFILE: RuntimeDeploymentProfile = {
  schema: DEPLOYMENT_PROFILE_SCHEMA,
  version: DEPLOYMENT_PROFILE_VERSION,
  id: "general",
  label: "General VellumOS",
  description: "A neutral VellumOS desktop for files, media, rooms and applications.",
  defaultLaunchTarget: "vellumos",
  vttFocused: false,
  features: {
    vtt: false,
    dice: false,
    maps: false,
    rooms: true,
    media: true,
    files: true,
    apps: true,
  },
  roleLabels: {
    administrator: "Administrator",
    user: "User",
  },
};

const PROFILES: Record<DeploymentProfileId, RuntimeDeploymentProfile> = {
  vtt: VTT_PROFILE,
  general: GENERAL_PROFILE,
};

export function normalizeDeploymentProfileId(value: unknown): DeploymentProfileId {
  const normalized = String(value || "").trim().toLowerCase();
  if (normalized === "general" || normalized === "desktop" || normalized === "non-vtt") {
    return "general";
  }
  return "vtt";
}

export function resolveDeploymentProfile(value: unknown): RuntimeDeploymentProfile {
  return PROFILES[normalizeDeploymentProfileId(value)];
}

export function isDeploymentFeatureEnabled(
  profile: RuntimeDeploymentProfile,
  feature: DeploymentFeature,
): boolean {
  return profile.features[feature] === true;
}
