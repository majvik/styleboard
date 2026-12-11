import { SCHEMA } from './project-share.mjs';

// No connection to the private board API, no fetch of client-supplied URLs.
export function createShareQuery(env = process.env, send = fetch) {
  let ready;
  async function run(sql, params) {
    const account = env.CLOUDFLARE_ACCOUNT_ID, db = env.D1_DATABASE_ID, token = env.CLOUDFLARE_API_TOKEN;
    if (!/^[\da-f]{32}$/i.test(account || '') || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(db || '') || !token)
      throw new Error('D1 unavailable');
    const endpoint = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/d1/database/' + db + '/query';
    const result = await send(endpoint, {method:'POST', redirect:'error', signal:AbortSignal.timeout(6000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer ' + token}, body:JSON.stringify({sql,params})});
    if (!result.ok) throw new Error('D1 unavailable');
    const data = await result.json(), statement = data?.result?.[0];
    if (data?.success !== true || statement?.success !== true || !Array.isArray(statement.results)) throw new Error('D1 unavailable');
    return statement.results;
  }
  return async (sql, params) => {
    // At most once per warm instance; transient initialization failures are retried.
    ready ??= run(SCHEMA,[]).catch(e => { ready = undefined; throw e; });
    await ready;
    return run(sql,params);
  };
}
