import type { WorkspaceStorage } from './hosted-workspace';

export const HOSTED_BROWSER_LOCK = 'sb:hosted-owner:locked';
const lockEndpoint = '/.netlify/functions/hosted-workspace?op=lock';
const maxSessionMs = 30 * 60_000;

type Timing = {expiresAt?:number;serverTime?:number};
export function hostedSessionDeadline(timing:Timing, requestedAt:number) {
  const {expiresAt,serverTime}=timing;
  if(typeof expiresAt!=='number'||typeof serverTime!=='number'||
    ![expiresAt,serverTime,requestedAt].every(Number.isSafeInteger))return null;
  const remaining=expiresAt-serverTime;
  return remaining>0&&remaining<=maxSessionMs?requestedAt+remaining:null;
}

export function hostedBrowserLocked(storage?:WorkspaceStorage) {
  try{return (storage??window.localStorage).getItem(HOSTED_BROWSER_LOCK)==='1';}catch{return false;}
}

export function setHostedBrowserLocked(locked:boolean,storage?:WorkspaceStorage) {
  try{
    const target=storage??window.localStorage;
    if(locked)target.setItem(HOSTED_BROWSER_LOCK,'1');
    else target.removeItem(HOSTED_BROWSER_LOCK);
    return true;
  }catch{return false;}
}

export async function clearHostedBrowserCookie(fetcher:typeof fetch=fetch) {
  try{
    const response=await fetcher(lockEndpoint,{
      method:'POST',headers:{'Content-Type':'application/json'},body:'{}',credentials:'same-origin',
      redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(5000),
    });
    return response.status===204;
  }catch{return false;}
}
