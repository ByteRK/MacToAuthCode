import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { isSea as runtimeIsSea } from 'node:sea'
import { resolveTimeZone } from './domain/time.js'
import {
  DEFAULT_UPLOAD_INTERVAL_MINUTES,
  MAX_UPLOAD_INTERVAL_MINUTES,
  MIN_UPLOAD_INTERVAL_MINUTES,
  type AuthDataUploadSettings,
  type DeploymentMode,
} from '../shared/data-link.js'
import {
  DEFAULT_DEVICE_REMARKS_PULL_INTERVAL_MINUTES,
  DEVICE_REMARKS_PULL_PATH_SUFFIX,
  MAX_DEVICE_REMARKS_PULL_INTERVAL_MINUTES,
  MIN_DEVICE_REMARKS_PULL_INTERVAL_MINUTES,
  type DeviceRemarksPullSettings,
} from '../shared/device-remarks.js'

export type { AuthDataUploadSettings, DeploymentMode, DeviceRemarksPullSettings }

export interface AppConfig {
  appName: string; host: string; port: number; adminUser: string; adminPassword: string; operationPassword:string
  dataDir: string; databasePath: string; publicDir: string;debug?:boolean
  /** Show the batch-import environment selector and allow PID suffixes; when false imports always use production. */
  importEnvironmentEnabled?: boolean
  /** Single display time zone for admin pages, console logs and Excel exports; timestamps stay UTC in the database. */
  timeZone:string
  /** `normal` (default) serves the full platform including device distribution; `mirror` is a read-mostly local copy. */
  deploymentMode?: DeploymentMode
  /** Auth data upload target. A missing/empty url disables uploading completely; the token is never logged or persisted. */
  authDataUpload?: AuthDataUploadSettings
  /** Cloud product-remark pull target. A missing/empty url disables pulling completely; the token is never logged or persisted. */
  deviceRemarksPull?: DeviceRemarksPullSettings
}

interface FileConfig {
  appName?:string;host?:string;port?:number|string;adminUser?:string;adminPassword?:string;operationPassword?:string;dataDir?:string;publicDir?:string;debug?:boolean|string;importEnvironmentEnabled?:boolean|string;timezone?:string
  deploymentMode?:unknown; authDataUpload?:unknown
  deviceRemarksPull?:unknown
}

export interface ConfigLoadOptions {
  argv?:string[];env?:NodeJS.ProcessEnv;cwd?:string;execPath?:string;sea?:boolean
}

function argument(name:string,argv:string[]):string|undefined {
  const prefix=`--${name}=`;const inline=argv.find(item=>item.startsWith(prefix))
  if(inline)return inline.slice(prefix.length)
  const index=argv.indexOf(`--${name}`),value=index>=0?argv[index+1]:undefined
  return value&&!value.startsWith('--')?value:undefined
}

function readJsonConfig(path:string,required:boolean):FileConfig {
  if(!existsSync(path)){if(required)throw new Error(`配置文件不存在：${path}`);return {}}
  let parsed:unknown
  try{parsed=JSON.parse(readFileSync(path,'utf8'))}catch(error){throw new Error(`配置文件 JSON 格式不正确：${path}（${(error as Error).message}）`)}
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error(`配置文件必须是 JSON 对象：${path}`)
  const config=parsed as Record<string,unknown>
  for(const key of ['appName','host','adminUser','adminPassword','operationPassword','dataDir','publicDir','timezone'])if(config[key]!==undefined&&typeof config[key]!=='string')throw new Error(`配置项 ${key} 必须是字符串`)
  if(config.port!==undefined&&typeof config.port!=='number'&&typeof config.port!=='string')throw new Error('配置项 port 必须是数字')
  if(config.debug!==undefined&&typeof config.debug!=='boolean'&&typeof config.debug!=='string')throw new Error('配置项 debug 必须是布尔值')
  if(config.importEnvironmentEnabled!==undefined&&typeof config.importEnvironmentEnabled!=='boolean'&&typeof config.importEnvironmentEnabled!=='string')throw new Error('配置项 importEnvironmentEnabled 必须是布尔值')
  if(config.deploymentMode!==undefined&&typeof config.deploymentMode!=='string')throw new Error('配置项 deploymentMode 必须是 normal 或 mirror')
  return config as FileConfig
}

/** Default deployment mode is `normal`; any other value than `normal`/`mirror` is a startup error. */
export function normalizeDeploymentMode(value:unknown):DeploymentMode {
  if(value===undefined)return 'normal'
  if(value==='normal'||value==='mirror')return value
  throw new Error('配置项 deploymentMode 必须是 normal 或 mirror')
}

/**
 * Normalises `authDataUpload` from config.json (and from already-normalised settings on AppConfig):
 * - url missing/null/blank disables upload entirely (token is dropped, interval still validated/defaulted)
 * - otherwise the url must be an absolute http/https URL without query/hash, the token non-empty
 * - intervalMinutes must be an integer in 1..1440 and defaults to 300
 */
export function parseAuthDataUpload(input:unknown):AuthDataUploadSettings {
  if(input===undefined)return {url:null,token:null,intervalMinutes:DEFAULT_UPLOAD_INTERVAL_MINUTES}
  if(input===null||typeof input!=='object'||Array.isArray(input))throw new Error('配置项 authDataUpload 必须是对象')
  const raw=input as Record<string,unknown>
  if(raw.url!==undefined&&raw.url!==null&&typeof raw.url!=='string')throw new Error('配置项 authDataUpload.url 必须是字符串')
  if(raw.token!==undefined&&raw.token!==null&&typeof raw.token!=='string')throw new Error('配置项 authDataUpload.token 必须是字符串')
  const intervalInput=raw.intervalMinutes
  let intervalMinutes=DEFAULT_UPLOAD_INTERVAL_MINUTES
  if(intervalInput!==undefined){
    if(typeof intervalInput!=='number'||!Number.isInteger(intervalInput)||intervalInput<MIN_UPLOAD_INTERVAL_MINUTES||intervalInput>MAX_UPLOAD_INTERVAL_MINUTES)throw new Error(`配置项 authDataUpload.intervalMinutes 必须是 ${MIN_UPLOAD_INTERVAL_MINUTES}-${MAX_UPLOAD_INTERVAL_MINUTES} 的整数`)
    intervalMinutes=intervalInput
  }
  const url=(raw.url??'').trim()
  if(!url)return {url:null,token:null,intervalMinutes}
  if(/\s/.test(url)||url.includes('?')||url.includes('#'))throw new Error('配置项 authDataUpload.url 不能包含空白、query 或 hash')
  let parsed:URL
  try{parsed=new URL(url)}catch{throw new Error('配置项 authDataUpload.url 必须是有效的绝对 http/https 地址')}
  if(parsed.protocol!=='http:'&&parsed.protocol!=='https:')throw new Error('配置项 authDataUpload.url 必须是有效的绝对 http/https 地址')
  if(!parsed.hostname)throw new Error('配置项 authDataUpload.url 必须是有效的绝对 http/https 地址')
  if(parsed.search||parsed.hash)throw new Error('配置项 authDataUpload.url 不能包含空白、query 或 hash')
  const token=(raw.token??'').trim()
  if(!token)throw new Error('配置项 authDataUpload.url 已配置时 token 不能为空')
  return {url:url.replace(/\/+$/,''),token,intervalMinutes}
}

/**
 * Normalises `deviceRemarksPull` from config.json (and from already-normalised settings on AppConfig):
 * - url missing/null/blank disables pulling entirely (a token is dropped, interval still validated/defaulted)
 * - otherwise the url must be an absolute http/https URL without credentials/query/hash/whitespace whose
 *   path (after stripping trailing slashes) ends with `/api/device/auth_code/device_remarks/v1`
 * - the token must be non-empty after trimming
 * - intervalMinutes must be an integer in 1..1440 and defaults to 30
 */
export function parseDeviceRemarksPull(input:unknown):DeviceRemarksPullSettings {
  if(input===undefined)return {url:null,token:null,intervalMinutes:DEFAULT_DEVICE_REMARKS_PULL_INTERVAL_MINUTES}
  if(input===null||typeof input!=='object'||Array.isArray(input))throw new Error('配置项 deviceRemarksPull 必须是对象')
  const raw=input as Record<string,unknown>
  if(raw.url!==undefined&&raw.url!==null&&typeof raw.url!=='string')throw new Error('配置项 deviceRemarksPull.url 必须是字符串')
  if(raw.token!==undefined&&raw.token!==null&&typeof raw.token!=='string')throw new Error('配置项 deviceRemarksPull.token 必须是字符串')
  const intervalInput=raw.intervalMinutes
  let intervalMinutes=DEFAULT_DEVICE_REMARKS_PULL_INTERVAL_MINUTES
  if(intervalInput!==undefined){
    if(typeof intervalInput!=='number'||!Number.isInteger(intervalInput)||intervalInput<MIN_DEVICE_REMARKS_PULL_INTERVAL_MINUTES||intervalInput>MAX_DEVICE_REMARKS_PULL_INTERVAL_MINUTES)throw new Error(`配置项 deviceRemarksPull.intervalMinutes 必须是 ${MIN_DEVICE_REMARKS_PULL_INTERVAL_MINUTES}-${MAX_DEVICE_REMARKS_PULL_INTERVAL_MINUTES} 的整数`)
    intervalMinutes=intervalInput
  }
  const url=(raw.url??'').trim()
  if(!url)return {url:null,token:null,intervalMinutes}
  if(/\s/.test(url)||url.includes('?')||url.includes('#'))throw new Error('配置项 deviceRemarksPull.url 不能包含空白、query 或 hash')
  let parsed:URL
  try{parsed=new URL(url)}catch{throw new Error('配置项 deviceRemarksPull.url 必须是有效的绝对 http/https 地址')}
  if(parsed.protocol!=='http:'&&parsed.protocol!=='https:')throw new Error('配置项 deviceRemarksPull.url 必须是有效的绝对 http/https 地址')
  if(!parsed.hostname)throw new Error('配置项 deviceRemarksPull.url 必须是有效的绝对 http/https 地址')
  if(parsed.search||parsed.hash)throw new Error('配置项 deviceRemarksPull.url 不能包含空白、query 或 hash')
  if(parsed.username||parsed.password||/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(url))throw new Error('配置项 deviceRemarksPull.url 不能包含用户名或密码')
  const normalized=url.replace(/\/+$/,'')
  let pathname:string
  try{pathname=new URL(normalized).pathname}catch{throw new Error('配置项 deviceRemarksPull.url 必须是有效的绝对 http/https 地址')}
  if(!pathname.endsWith(DEVICE_REMARKS_PULL_PATH_SUFFIX))throw new Error(`配置项 deviceRemarksPull.url 路径必须以 ${DEVICE_REMARKS_PULL_PATH_SUFFIX} 结尾`)
  const token=(raw.token??'').trim()
  if(!token)throw new Error('配置项 deviceRemarksPull.url 已配置时 deviceRemarksPull.token 不能为空')
  return {url:normalized,token,intervalMinutes}
}

/** Resolve the deployment mode from an AppConfig-shaped value (used by buildApp and tooling). */
export function resolveDeploymentMode(config:Pick<AppConfig,'deploymentMode'>):DeploymentMode {
  return normalizeDeploymentMode(config.deploymentMode)
}

/** CLI > environment > JSON file > built-in defaults. Credentials never enter the database. */
export function loadConfig(options:ConfigLoadOptions={}):AppConfig {
  const argv=options.argv??process.argv,env=options.env??process.env,cwd=options.cwd??process.cwd(),sea=options.sea??runtimeIsSea()
  const runtimeDir=sea?dirname(options.execPath??process.execPath):cwd
  const explicitConfig=argument('config',argv),hasConfigArgument=argv.some(item=>item==='--config'||item.startsWith('--config='))
  if(hasConfigArgument&&!explicitConfig)throw new Error('--config 必须指定 JSON 文件路径')
  const configPath=explicitConfig?resolve(cwd,explicitConfig):resolve(runtimeDir,'config.json')
  const file=readJsonConfig(configPath,explicitConfig!==undefined),configDir=dirname(configPath)
  const cliDataDir=argument('data-dir',argv),envDataDir=env.AUTH_PLATFORM_DATA_DIR
  const dataDir=cliDataDir?resolve(cwd,cliDataDir):envDataDir?resolve(cwd,envDataDir):file.dataDir?resolve(configDir,file.dataDir):resolve(runtimeDir,'data')
  const cliPublicDir=argument('public-dir',argv),envPublicDir=env.AUTH_PLATFORM_PUBLIC_DIR
  const publicDir=cliPublicDir?resolve(cwd,cliPublicDir):envPublicDir?resolve(cwd,envPublicDir):file.publicDir?resolve(configDir,file.publicDir):(sea?resolve(runtimeDir,'public'):resolve(runtimeDir,'dist','public'))
  const inlineDebug=argument('debug',argv),cliDebug=inlineDebug??(argv.includes('--debug')?'true':undefined)
  const config:AppConfig={
    appName:argument('app-name',argv)??env.AUTH_PLATFORM_NAME??file.appName??'授权码分发平台',
    host:argument('host',argv)??env.AUTH_PLATFORM_HOST??file.host??'0.0.0.0',
    port:Number(argument('port',argv)??env.AUTH_PLATFORM_PORT??file.port??8080),
    adminUser:argument('admin-user',argv)??env.AUTH_PLATFORM_ADMIN_USER??file.adminUser??'admin',
    adminPassword:argument('admin-password',argv)??env.AUTH_PLATFORM_ADMIN_PASSWORD??file.adminPassword??'Abcd+123',
    operationPassword:argument('operation-password',argv)??env.AUTH_PLATFORM_OPERATION_PASSWORD??file.operationPassword??'Operate+123',
    dataDir,databasePath:resolve(dataDir,'auth-platform.db'),publicDir,
    debug:parseBoolean(cliDebug??env.AUTH_PLATFORM_DEBUG??file.debug??false,'debug'),
    importEnvironmentEnabled:parseBoolean(file.importEnvironmentEnabled??false,'importEnvironmentEnabled'),
    timeZone:resolveTimeZone(argument('timezone',argv)??env.AUTH_PLATFORM_TIMEZONE??file.timezone),
    deploymentMode:normalizeDeploymentMode(file.deploymentMode),
    authDataUpload:parseAuthDataUpload(file.authDataUpload),
    deviceRemarksPull:parseDeviceRemarksPull(file.deviceRemarksPull),
  }
  if(!Number.isInteger(config.port)||config.port<1||config.port>65535)throw new Error('端口必须在 1-65535 之间')
  if(!config.appName.trim())throw new Error('系统名称不能为空')
  if(!config.host.trim())throw new Error('监听地址不能为空')
  if(!config.adminUser||!config.adminPassword)throw new Error('管理员用户名和密码不能为空')
  if(!config.operationPassword)throw new Error('授权码操作密码不能为空')
  mkdirSync(config.dataDir,{recursive:true})
  return config
}

function parseBoolean(value:unknown,name:string){if(typeof value==='boolean')return value;const normalized=String(value).trim().toLowerCase();if(['1','true','yes','on'].includes(normalized))return true;if(['0','false','no','off'].includes(normalized))return false;throw new Error(`配置项 ${name} 必须是 true 或 false`)}
