// The portal's fixed settings. They live in code on purpose: changing one is a pull request that
// Jess merges, never a setting someone can flip in a dashboard.

// The only addresses the portal answers on. Anything else (another pages.dev name, a preview
// deployment, a raw IP, a port) gets 421 and reads nothing, so the pages.dev address can't stay
// open behind the real one, and deleting the support CNAME really does take the portal offline.
//   support.jsspec.uk                       the real address (decision PB1)
//   js-spec-support-portal-demo.pages.dev   the demo project, made-up data only (section 7)
export const ALLOWED_HOSTS = Object.freeze(['support.jsspec.uk', 'js-spec-support-portal-demo.pages.dev']);

// Every page carries the DEMO banner until the go-live gate (B8) says otherwise. There is no
// switch for it: removing it is a code change Jess reviews.
export const DEMO = true;

// The D1 binding's name. Jess sets it in the Pages project (Settings, Bindings): D1 database, DB.
export const DB_BINDING = 'DB';
