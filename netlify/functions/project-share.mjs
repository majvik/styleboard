// Netlify Functions v2. Exposed separately from /api/* and the existing cloud boards.
import { createShareHandler } from '../lib/project-share.mjs';
import { createShareQuery } from '../lib/project-share-d1.mjs';
export default createShareHandler({query:createShareQuery()});
