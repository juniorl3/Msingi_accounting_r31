/** The one place the app version is written in source. A test checks it matches package.json, tauri.conf.json and Cargo.toml. */
export const APP_VERSION = "0.14.6";
/** The release label inside this version. Shown beside the version in the sidebar and Settings > About, and on the user guide. */
export const RELEASE = "r31";
export const VERSION_LABEL = `v${APP_VERSION} ${RELEASE}`;
