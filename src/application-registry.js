// The generated project's `tools/infra9core-app.mjs` is the single
// implementation of the application registry. The package CLI and doctor
// import it directly so the two can never drift apart.
export {
  APP_PATH_PATTERN,
  APPLICATION_USAGE,
  ID_PATTERN,
  createApplication,
  createApplicationRegistration,
  listApplications,
  parseApplicationArguments,
  readApplicationRegistry,
  registerApplication,
  registrationFileName,
  runApplicationCommand,
  unregisterApplication,
  validateApplicationRegistration,
  validateApplicationRegistry,
} from "../templates/project/base/tools/infra9core-app.mjs";
