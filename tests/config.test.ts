import{mkdirSync,mkdtempSync,rmSync,writeFileSync}from'node:fs'
import{tmpdir}from'node:os'
import{join}from'node:path'
import{afterEach,describe,expect,it}from'vitest'
import{loadConfig}from'../server/config.js'

describe('runtime configuration precedence',()=>{
  const dirs:string[]=[]
  afterEach(()=>{for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true})})
  const workspace=()=>{const dir=mkdtempSync(join(tmpdir(),'auth-config-test-'));dirs.push(dir);return dir}

  it('uses CLI over environment over config.json over defaults',()=>{
    const dir=workspace();writeFileSync(join(dir,'config.json'),JSON.stringify({host:'file-host',port:7000,adminUser:'file-user',adminPassword:'file-pass',operationPassword:'file-operation',dataDir:'file-data'}))
    const config=loadConfig({cwd:dir,sea:false,argv:['node','app','--host','cli-host','--port=9000','--operation-password','cli-operation','--debug'],env:{AUTH_PLATFORM_HOST:'env-host',AUTH_PLATFORM_ADMIN_USER:'env-user',AUTH_PLATFORM_OPERATION_PASSWORD:'env-operation'}})
    expect(config).toMatchObject({host:'cli-host',port:9000,adminUser:'env-user',adminPassword:'file-pass',operationPassword:'cli-operation',dataDir:join(dir,'file-data'),debug:true,importEnvironmentEnabled:false})
  })

  it('supports an explicit config path and resolves its paths relative to that file',()=>{
    const dir=workspace(),settings=join(dir,'settings');mkdirSync(settings)
    writeFileSync(join(settings,'custom.json'),JSON.stringify({port:8123,adminPassword:'secret',dataDir:'storage',publicDir:'assets',importEnvironmentEnabled:true}))
    const config=loadConfig({cwd:dir,sea:false,argv:['node','app','--config','settings/custom.json'],env:{}})
    expect(config).toMatchObject({port:8123,dataDir:join(settings,'storage'),publicDir:join(settings,'assets'),importEnvironmentEnabled:true})
    writeFileSync(join(settings,'custom-off.json'),JSON.stringify({importEnvironmentEnabled:false}))
    expect(loadConfig({cwd:dir,sea:false,argv:['node','app','--config','settings/custom-off.json'],env:{}}).importEnvironmentEnabled).toBe(false)
    writeFileSync(join(settings,'invalid.json'),JSON.stringify({importEnvironmentEnabled:123}))
    expect(()=>loadConfig({cwd:dir,sea:false,argv:['node','app','--config','settings/invalid.json'],env:{}})).toThrow('配置项 importEnvironmentEnabled 必须是布尔值')
  })

  it('ignores a missing default file but rejects a missing explicit file',()=>{
    const dir=workspace();expect(loadConfig({cwd:dir,sea:false,argv:['node','app'],env:{}}).port).toBe(8080)
    expect(()=>loadConfig({cwd:dir,sea:false,argv:['node','app','--config','missing.json'],env:{}})).toThrow('配置文件不存在')
  })

  it('resolves the display time zone from CLI over environment over config.json',()=>{
    const dir=workspace();writeFileSync(join(dir,'config.json'),JSON.stringify({timezone:'Europe/Berlin'}))
    expect(loadConfig({cwd:dir,sea:false,argv:['node','app'],env:{}}).timeZone).toBe('Europe/Berlin')
    expect(loadConfig({cwd:dir,sea:false,argv:['node','app'],env:{AUTH_PLATFORM_TIMEZONE:'Asia/Tokyo'}}).timeZone).toBe('Asia/Tokyo')
    expect(loadConfig({cwd:dir,sea:false,argv:['node','app','--timezone','UTC'],env:{AUTH_PLATFORM_TIMEZONE:'Asia/Tokyo'}}).timeZone).toBe('UTC')
    expect(()=>loadConfig({cwd:dir,sea:false,argv:['node','app','--timezone','Not/AZone'],env:{}})).toThrow('时区配置无效')
  })
})
