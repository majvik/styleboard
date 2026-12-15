import { DeleteObjectsCommand,GetObjectCommand,HeadObjectCommand,PutObjectCommand,S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHostedWorkspace,hostedConfiguration,frameKeyInfo } from '../lib/hosted-workspace.mjs';

function database(env){
  const account=env.CLOUDFLARE_ACCOUNT_ID, id=env.D1_DATABASE_ID, token=env.CLOUDFLARE_API_TOKEN;
  if(!/^[a-f0-9]{32}$/i.test(account||'')||!/^[a-f0-9-]{36}$/i.test(id||'')||!token)return null;
  const endpoint='https://api.cloudflare.com/client/v4/accounts/'+account+'/d1/database/'+id+'/query';
  return {async query(sql,params){
    const response=await fetch(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({sql,params})});
    if(!response.ok)throw Error('D1 unavailable');
    const out=await response.json(), statement=out?.result?.[0];
    if(out?.success!==true||statement?.success!==true||!Array.isArray(statement.results))throw Error('D1 unavailable');
    return statement.results;
  }};
}
function privateR2(env,workspaceId){
  const account=env.CLOUDFLARE_ACCOUNT_ID, bucket=env.STYLEBOARD_HOSTED_R2_BUCKET,
    key=env.R2_ACCESS_KEY_ID, secret=env.R2_SECRET_ACCESS_KEY;
  if(!/^[a-f0-9]{32}$/i.test(account||'')||!/^[a-z0-9-]{3,63}$/.test(bucket||'')||!key||!secret||bucket===env.R2_BUCKET)return null;
  const endpoint='https://'+account+'.r2.cloudflarestorage.com';
  const client=new S3Client({region:'auto',endpoint,forcePathStyle:true,maxAttempts:1,credentials:{accessKeyId:key,secretAccessKey:secret}});
  const args=Key=>{
    if(!frameKeyInfo(Key,workspaceId)&&(!Key?.startsWith('hosted/'+workspaceId+'/')||!/^[a-f0-9-]{36}$/.test(Key.slice(('hosted/'+workspaceId+'/').length))))throw Error('Asset unavailable');
    return {Bucket:bucket,Key};
  };
  return {
    read:(key,lifetime=120)=>getSignedUrl(client,new GetObjectCommand(args(key)),{expiresIn:Math.max(1,Math.min(120,lifetime))}),
    write:(key,type,bytes)=>getSignedUrl(client,new PutObjectCommand({...args(key),ContentType:type,ContentLength:bytes}),{expiresIn:120,signableHeaders:new Set(['content-type','content-length'])}),
    async head(key){
      const x=await client.send(new HeadObjectCommand(args(key)),{abortSignal:AbortSignal.timeout(6000)});
      return {type:x.ContentType,bytes:x.ContentLength};
    },
    async retireFrames(keys){
      if(!keys.length||keys.length>1000||keys.some(key=>!frameKeyInfo(key,workspaceId)))throw Error('Invalid preview scope');
      await client.send(new DeleteObjectsCommand({Bucket:bucket,Delete:{Objects:keys.map(Key=>({Key})),Quiet:true}}),
        {abortSignal:AbortSignal.timeout(2500)});
    },
  };
}
let service;
export default async function handler(request,context){
  const env=process.env, config=hostedConfiguration(env);
  service??=createHostedWorkspace({env,db:config?database(env):null,r2ForWorkspace:workspaceId=>privateR2(env,workspaceId)});
  return service(request,context);
}
