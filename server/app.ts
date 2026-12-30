import { existsSync } from 'node:fs'
import { join } from 'node:path'
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify'
import cookie from '@fastify/cookie'
import formbody from '@fastify/formbody'
import multipart from '@fastify/multipart'
import fastifyStatic from '@fastify/static'
import type { AppConfig } from './config.js'
import { Database } from './db/database.js'
import { localTimestamp, timeZoneOffsetMinutes } from './domain/time.js'
import { AuthCodeRepository } from './repositories/auth-code-repository.js'
import { AuditService } from './services/audit-service.js'
import { AuditArchiveService } from './services/audit-archive-service.js'
import { AuthService } from './services/auth-service.js'
import { DistributionService } from './services/distribution-service.js'
import { InventoryService } from './services/inventory-service.js'
import { ExcelService } from './services/excel-service.js'
import { PidService } from './services/pid-service.js'
import { AdbService } from './services/adb-service.js'
import { TelnetService } from './services/telnet-service.js'
import { ProductionCounterService } from './services/production-counter-service.js'
import { ImportBatchService } from './services/import-batch-service.js'
import { RecordService } from './services/record-service.js'
import { ExportService } from './services/export-service.js'
import { registerRecordRoutes } from './routes/record-routes.js'
import { DataUploadService, type DataUploadLogger } from './services/data-upload-service.js'
import { MirrorService, type MirrorServiceHooks } from './services/mirror-service.js'
import { registerDataLinkRoutes } from './routes/data-link-routes.js'
import { DeviceRemarksPullService, type DeviceRemarksPullLogger } from './services/device-remarks-pull-service.js'
import { registerDeviceRemarksRoutes } from './routes/device-remarks-routes.js'
import { resolveDeploymentMode } from './config.js'
import { DEFAULT_IMPORT_ENVIRONMENT } from '../shared/import-environment.js'

const numberParam=(value:unknown,fallback:number,min=1,max=100)=>Math.min(Math.max(Number(value)||fallback,min),max)

/** Optional seams used by tests (HTTP upload fake, clock, timers, mirror import failure injection). */
export interface AppOptions {
  fetchImpl?: typeof fetch
  now?: () => Date
  dataUpload?: { initialDelayMs?: number; intervalMs?: number; requestTimeoutMs?: number; logger?: DataUploadLogger }
  mirror?: { previewTtlMs?: number; limits?: { maxCompressedBytes?: number; maxDecompressedBytes?: number }; hooks?: MirrorServiceHooks; logger?: { error(...args: unknown[]): void } }
  deviceRemarksPull?: { initialDelayMs?: number; intervalMs?: number; requestTimeoutMs?: number; logger?: DeviceRemarksPullLogger }
  /** Synonym for `deviceRemarksPull` (same injection seams). */
  deviceRemarks?: { initialDelayMs?: number; intervalMs?: number; requestTimeoutMs?: number; logger?: DeviceRemarksPullLogger }
}

export async function buildApp(config:AppConfig,database=new Database(config.databasePath),options:AppOptions={}) {
  const deploymentMode=resolveDeploymentMode(config),mirrorMode=deploymentMode==='mirror',distributionEnabled=!mirrorMode
  const app=Fastify({logger:config.debug===true,bodyLimit:50*1024*1024});await app.register(cookie);await app.register(formbody);await app.register(multipart,{limits:{fileSize:50*1024*1024}})
  const importEnvironmentEnabled=config.importEnvironmentEnabled===true
  // Mirror preview uploads raw `.tar.gz` bodies: keep the request stream intact (streamed to disk with explicit
  // 512 MiB/1 GiB caps by the mirror service) instead of letting the tolerant string parser below decode binary bytes.
  // Every other route keeps the legacy string decoding so unusual device content types behave exactly as before.
  app.addContentTypeParser(['application/gzip','application/x-gzip'],(request,payload,done)=>{
    if(request.url.startsWith('/api/admin/mirror/preview'))return done(null,payload)
    const chunks:Buffer[]=[]
    payload.on('data',(chunk:Buffer)=>chunks.push(Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk)))
    payload.on('end',()=>done(null,Buffer.concat(chunks).toString('utf8')))
    payload.on('error',(error)=>done(error))
  })
  // The legacy endpoint accepted uncommon content types and then fell back to query parameters.
  app.addContentTypeParser('*',{parseAs:'string'},(_request,body,done)=>done(null,body))
  const repo=new AuthCodeRepository(database);const audit=new AuditService(database);const auditArchives=new AuditArchiveService(database,config.dataDir);const auth=new AuthService(config);const productionCounters=new ProductionCounterService(database,audit);const distribution=new DistributionService(repo,audit,productionCounters,{mirrorMode});const inventory=new InventoryService(repo,audit,config.operationPassword);const excel=new ExcelService(repo,audit,config.timeZone);const pids=new PidService(database,audit);const adb=new AdbService(distribution,audit);const telnet=new TelnetService(distribution,audit);const deviceRequests=new WeakMap<FastifyRequest,Record<string,unknown>>()
  const importBatches=new ImportBatchService(database,audit);const records=new RecordService(database,auditArchives,repo);const recordExports=new ExportService(records,config.timeZone)
  // Auth data upload (normal only; no-op when url is empty) and local mirror import (mirror only; status readable in both modes).
  const dataUpload=new DataUploadService({database,dataDir:config.dataDir,config,fetchImpl:options.fetchImpl,now:options.now,initialDelayMs:options.dataUpload?.initialDelayMs,intervalMs:options.dataUpload?.intervalMs,requestTimeoutMs:options.dataUpload?.requestTimeoutMs,logger:options.dataUpload?.logger})
  const mirror=new MirrorService({database,dataDir:config.dataDir,config,now:options.now,previewTtlMs:options.mirror?.previewTtlMs,limits:options.mirror?.limits,hooks:options.mirror?.hooks,logger:options.mirror?.logger})
  // Cloud product remarks: scheduled + manual pull, enabled in BOTH normal and mirror modes when configured.
  const remarksOptions=options.deviceRemarksPull??options.deviceRemarks
  const deviceRemarksPull=new DeviceRemarksPullService({database,config,fetchImpl:options.fetchImpl,now:options.now,initialDelayMs:remarksOptions?.initialDelayMs,intervalMs:remarksOptions?.intervalMs,requestTimeoutMs:remarksOptions?.requestTimeoutMs,logger:remarksOptions?.logger})
  const runArchive=()=>{try{const result=auditArchives.archive();if(result.archived)console.log(`已自动归档 ${result.archived} 条审计日志。`)}catch(error){console.error('审计日志自动归档失败，主库数据未删除：',error)}}
  // Mirror mode never auto-archives (the active archive directory is maintained by mirror imports only).
  let archiveTimer:ReturnType<typeof setInterval>|undefined
  if(!mirrorMode){runArchive();archiveTimer=setInterval(runArchive,24*60*60*1000);archiveTimer.unref()}else{try{mirror.cleanupExpiredStaging()}catch{/* cleanup is best effort */}}
  app.addHook('onClose',()=>{if(archiveTimer)clearInterval(archiveTimer);dataUpload.close();deviceRemarksPull.close();database.close()})
  app.addHook('onSend',async(request,reply,payload)=>{if(request.url.startsWith('/api/device/')){reply.headers({'access-control-allow-origin':'*','access-control-allow-methods':'POST, OPTIONS','access-control-allow-headers':'Content-Type, Authorization','access-control-max-age':'86400'});if(request.method==='POST'&&request.url.startsWith('/api/device/authorize'))logDeviceExchange(request,reply,payload,deviceRequests.get(request),config.timeZone)}return payload})
  // Device distribution is a normal-mode surface; mirror deployments leave these routes unregistered (unmatched API → 404).
  if(!mirrorMode){
  app.options('/api/device/authorize',async(_,reply)=>reply.code(204).send())
  app.post('/api/device/authorize',async(request,reply)=>{const data=await devicePayload(request);deviceRequests.set(request,data);const mac=String(data.mac??'').trim();const pid=String(data.pid??'').trim();if(!mac)return reply.code(400).send({success:false,message:'请求体缺少 mac 字段'});if(!pid)return reply.code(400).send({success:false,message:'请求体缺少 pid 字段'});try{const result=distribution.distribute(mac,pid,request.ip);return reply.code(result.status).send(result.body)}catch(error){return reply.code(400).send({success:false,message:(error as Error).message})}})
  }
  app.get('/healthz',async()=>({success:true,message:'ok'}))

  app.post('/api/admin/login',async(request,reply)=>{const body=request.body as Record<string,string>;if(!auth.verifyCredentials(body?.username??'',body?.password??''))return reply.code(401).send({success:false,message:'用户名或密码错误'});reply.setCookie('auth_session',auth.issue(),{httpOnly:true,sameSite:'strict',path:'/'});return {success:true,data:{username:body.username,importEnvironmentEnabled,deploymentMode,distributionEnabled}}})
  app.post('/api/admin/logout',async(_,reply)=>{reply.clearCookie('auth_session',{path:'/'});return {success:true}})
  app.addHook('preHandler',async(request,reply)=>{if(request.url.startsWith('/api/admin/')&&!request.url.startsWith('/api/admin/login')&&!auth.verify(request.cookies.auth_session))return reply.code(401).send({success:false,message:'未登录或登录已失效'})})
  app.get('/api/admin/session',async()=>({success:true,data:{username:config.adminUser,permissions:['*'],importEnvironmentEnabled,deploymentMode,distributionEnabled}}))
  // Admin pages render stored UTC timestamps with this single zone so pages, console logs and exports agree.
  app.get('/api/admin/time',async()=>({success:true,data:{timeZone:config.timeZone,offsetMinutes:timeZoneOffsetMinutes(config.timeZone),now:localTimestamp(new Date(),config.timeZone)}}))
  app.get('/api/admin/overview',async()=>({success:true,data:{summary:repo.summary(),activeProductionCounters:productionCounters.activeSummary()}}))
  app.get('/api/admin/production-counters',async()=>({success:true,data:{items:productionCounters.list()}}))
  // Starting/cancelling production counters is a distribution-side action and is unavailable in mirror mode (GET list stays readable).
  if(!mirrorMode){
  app.post('/api/admin/production-counters/start',async(request,reply)=>{try{const body=request.body as{pid?:string;targetCount?:number;note?:string};return{success:true,data:productionCounters.start(String(body?.pid??''),Number(body?.targetCount),String(body?.note??''))}}catch(error){return apiError(reply,error)}})
  app.delete('/api/admin/production-counters/:pid',async(request,reply)=>{try{return{success:true,data:productionCounters.cancel(decodeURIComponent((request.params as{pid:string}).pid))}}catch(error){return apiError(reply,error)}})
  }
  app.get('/api/admin/pids',async(request)=>{const q=request.query as Record<string,string>;return {success:true,data:pids.list({page:numberParam(q.page,1),pageSize:numberParam(q.pageSize,20),search:q.search??''})}})
  // Toggling PID distribution is disabled in mirror mode; the rest of the PID APIs (list/options/remark) stay available.
  if(!mirrorMode){
  app.put('/api/admin/pids/:pid/distribution',async(request,reply)=>{try{const active=(request.body as{active?:unknown})?.active;if(typeof active!=='boolean')throw new Error('active 必须是布尔值');return{success:true,data:pids.setDistribution(decodeURIComponent((request.params as{pid:string}).pid),active)}}catch(error){return apiError(reply,error)}})
  }
  app.get('/api/admin/pids/options',async()=>({success:true,data:pids.options()}))
  app.post('/api/admin/pids/remarks/import',async(request,reply)=>{try{const{buffer}=await uploaded(request);return{success:true,data:pids.importRemarks(buffer)}}catch(error){return apiError(reply,error)}})
  app.put('/api/admin/pids/:pid/remark',async(request,reply)=>{try{return {success:true,data:pids.updateRemark(decodeURIComponent((request.params as {pid:string}).pid),String((request.body as {remark?:string})?.remark??''))}}catch(error){return apiError(reply,error)}})
  app.get('/api/admin/codes',async(request)=>{const q=request.query as Record<string,string>;return {success:true,data:repo.list({page:numberParam(q.page,1),pageSize:numberParam(q.pageSize,20),search:q.search,status:q.status,pid:q.pid})}})
  app.post('/api/admin/codes',async(request,reply)=>{try{return {success:true,data:inventory.create(request.body as never)}}catch(error){return apiError(reply,error)}})
  app.put('/api/admin/codes/:id',async(request,reply)=>{try{const body=request.body as Record<string,unknown>;return {success:true,data:inventory.update(Number((request.params as {id:string}).id),body as never,String(body.password??''))}}catch(error){return apiError(reply,error)}})
  app.post('/api/admin/codes/:id/unbind',async(request,reply)=>{try{const body=request.body as {password?:string};return {success:true,data:inventory.unbind(Number((request.params as {id:string}).id),body?.password??'')}}catch(error){return apiError(reply,error)}})
  app.post('/api/admin/codes/delete',async(request,reply)=>{try{const body=request.body as {ids:number[];password:string};return {success:true,data:inventory.delete(body.ids??[],body.password??'')}}catch(error){return apiError(reply,error)}})
  // ADB/Telnet authorization writers actively distribute codes, so mirror mode does not expose these routes at all.
  if(!mirrorMode){
  app.get('/api/admin/adb/devices',async()=>({success:true,data:await adb.devices()}))
  app.post('/api/admin/adb/write',async(request,reply)=>{try{const body=request.body as{serial?:string;pid?:string;networkInterface?:string;targetPath?:string;template?:string};return{success:true,data:await adb.write({serial:body.serial??'',pid:body.pid??'',networkInterface:body.networkInterface??'',targetPath:body.targetPath??'',template:body.template??'',clientIp:request.ip})}}catch(error){return apiError(reply,error)}})
  app.post('/api/admin/adb/reboot',async(request,reply)=>{try{return{success:true,data:await adb.reboot(String((request.body as{serial?:string})?.serial??''))}}catch(error){return apiError(reply,error)}})
  app.post('/api/admin/telnet/check',async(request,reply)=>{try{const body=request.body as{host?:string;port?:number;username?:string;password?:string};return{success:true,data:await telnet.check(body.host??'',Number(body.port??23),body.username??'',body.password??'')}}catch(error){return apiError(reply,error)}})
  app.post('/api/admin/telnet/reboot',async(request,reply)=>{try{const body=request.body as{host?:string;port?:number;username?:string;password?:string};return{success:true,data:await telnet.reboot(body.host??'',Number(body.port??23),body.username??'',body.password??'')}}catch(error){return apiError(reply,error)}})
  app.post('/api/admin/telnet/write',async(request,reply)=>{try{const body=request.body as{host?:string;port?:number;username?:string;password?:string;pid?:string;networkInterface?:string;targetPath?:string;template?:string};return{success:true,data:await telnet.write({host:body.host??'',port:Number(body.port??23),username:body.username??'',password:body.password??'',pid:body.pid??'',networkInterface:body.networkInterface??'',targetPath:body.targetPath??'',template:body.template??'',clientIp:request.ip})}}catch(error){return apiError(reply,error)}})
  }
  // Clean import endpoints: camelCase multipart fields only (sourceBatch/defaultPid/environment/runKey/batchKey/fileName).
  app.post('/api/admin/imports/preview',async(request,reply)=>{try{const {buffer,fields}=await uploaded(request);const environment=importEnvironmentEnabled?fields.environment??'':DEFAULT_IMPORT_ENVIRONMENT;return {success:true,data:excel.preview(buffer,fields.sourceBatch??'',fields.defaultPid??'',environment)}}catch(error){return apiError(reply,error)}})
  app.post('/api/admin/imports',async(request,reply)=>{try{const {buffer,fields,filename}=await uploaded(request);const explicitFileName=String(fields.fileName??'').trim();const meta={fileName:explicitFileName||filename||'',actor:config.adminUser,clientIp:request.ip,runKey:fields.runKey??null,batchKey:fields.batchKey??null,environment:importEnvironmentEnabled?fields.environment??'':DEFAULT_IMPORT_ENVIRONMENT};return {success:true,data:excel.import(buffer,fields.sourceBatch??'',fields.defaultPid??'',meta)}}catch(error){return apiError(reply,error)}})
  app.get('/api/admin/imports/template',async(_,reply)=>sendWorkbook(reply,excel.template(),'auth-codes-template.xlsx'))
  // Page-facing record/export routes live in record-routes; registered after the preHandler above so they share its auth.
  registerRecordRoutes(app,{importBatches,records,exports:recordExports,auditArchives,exportPidRemarks:()=>pids.exportRemarks()})
  // Data upload status/manual-run and mirror preview/import/status routes; registered after the preHandler so they share its auth.
  registerDataLinkRoutes(app,{upload:dataUpload,mirror})
  // Cloud product-remark sync status/manual-pull routes; registered after the preHandler so they share its auth.
  registerDeviceRemarksRoutes(app,{pull:deviceRemarksPull})

  if(existsSync(config.publicDir)){await app.register(fastifyStatic,{root:config.publicDir,wildcard:false});app.setNotFoundHandler((request,reply)=>{if(request.method==='GET'&&!request.url.startsWith('/api/'))return reply.sendFile('index.html');return reply.code(404).send({success:false,message:'接口不存在'})})}
  // Normal mode + configured url: run once shortly after startup, then every intervalMinutes (unref'd timer cleared on close).
  dataUpload.start()
  // Configured cloud remark pull: run once shortly after startup (both modes), then every intervalMinutes.
  deviceRemarksPull.start()
  return app
}

async function devicePayload(request:FastifyRequest):Promise<Record<string,unknown>>{
  const query=request.query&&typeof request.query==='object'?request.query as Record<string,unknown>:{}
  if(request.isMultipart()){const data:Record<string,unknown>={...query};for await(const part of request.parts()){if(part.type==='field')data[part.fieldname]=part.value;else part.file.resume()}return data}
  const body=request.body
  if(body&&typeof body==='object')return {...query,...body as Record<string,unknown>}
  if(typeof body==='string')return {...query,...parseDeviceText(body)}
  return query
}

/** Keep the device boundary tolerant: embedded clients often cannot send standard JSON. */
function parseDeviceText(body:string):Record<string,string>{
  const text=body.trim();if(!text)return {}
  try{const parsed=JSON.parse(text);if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))return Object.fromEntries(Object.entries(parsed).map(([key,value])=>[key,String(value??'')]))}catch{}
  const xml:Record<string,string>={};for(const key of ['mac','pid']){const match=text.match(new RegExp(`<${key}[^>]*>([^<]*)</${key}>`,'i'));if(match)xml[key]=match[1].trim()}if(Object.keys(xml).length)return xml
  const params=new URLSearchParams(text.replace(/\r?\n/g,'&'));if(params.has('mac')||params.has('pid'))return Object.fromEntries(params.entries())
  const values:Record<string,string>={};for(const line of text.split(/[&\r\n]+/)){const match=line.match(/^\s*(mac|pid)\s*[:=]\s*(.*?)\s*$/i);if(match)values[match[1].toLowerCase()]=match[2]}return values
}
async function uploaded(request:FastifyRequest){const fields:Record<string,string>={};let buffer:Buffer|undefined;let filename:string|undefined;for await(const part of request.parts()){if(part.type==='file'){buffer=await part.toBuffer();filename=part.filename}else fields[part.fieldname]=String(part.value)}if(!buffer)throw new Error('请选择文件');return {buffer,fields,filename}}
function apiError(reply:FastifyReply,error:unknown){const typed=error as Error&{details?:string[];statusCode?:number;status?:number};const message=typed.message;const conflict=message.includes('UNIQUE constraint failed');const status=typeof typed.statusCode==='number'?typed.statusCode:typeof typed.status==='number'?typed.status:(conflict?409:400);const body:Record<string,unknown>={success:false,message:conflict&&status===409?'同一 PID 下的 DID 不能重复':message};if(Array.isArray(typed.details))body.errors=typed.details;return reply.code(status).send(body)}
function sendWorkbook(reply:FastifyReply,buffer:Buffer,name:string){return reply.header('content-type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('content-disposition',`attachment; filename="${name}"`).send(buffer)}
function logDeviceExchange(request:FastifyRequest,reply:FastifyReply,payload:unknown,parsedBody?:Record<string,unknown>,timeZone?:string){let responseBody=payload;try{if(typeof payload==='string')responseBody=JSON.parse(payload)}catch{}const record={time:localTimestamp(new Date(),timeZone),timeZone,request:{method:request.method,url:request.url,ip:request.ip,headers:request.headers,query:request.query,body:parsedBody??request.body??null},response:{statusCode:reply.statusCode,headers:reply.getHeaders(),body:responseBody}};console.log(`[设备授权请求]\n${JSON.stringify(record,null,2)}`)}
