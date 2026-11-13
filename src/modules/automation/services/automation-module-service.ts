// Medusa registers every file in `services/` in the module's own container,
// which is the only service lookup a module loader has. The module's main
// service stays in ../service.ts.
export { default } from "../service"
