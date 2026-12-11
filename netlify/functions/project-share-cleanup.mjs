import { DAY, SQL } from '../lib/project-share.mjs';
import { createShareQuery } from '../lib/project-share-d1.mjs';

// Netlify schedules run on published deploys only. Run after disabling new links
// too, as long as share configuration is retained, so expired payloads are removed.
const query = createShareQuery();
export const config = {schedule:'@daily'};
export default async function cleanup() {
  if (process.env.STYLEBOARD_SHARE_ORIGIN && process.env.STYLEBOARD_SHARE_RATE_SECRET) {
    try {
      const now = Date.now();
      await query(SQL.clean,[now,now-DAY]);
    } catch { return new Response(null,{status:503}); }
  }
  return new Response(null,{status:204});
}
