import * as XLSX from 'xlsx'
import { AuthCodeRepository } from '../repositories/auth-code-repository.js'
import { AuditService } from './audit-service.js'
import { ImportBatchService, computeRunStatus, resolveBatchKey, type ImportRowInput } from './import-batch-service.js'
import { normalizePid } from '../domain/normalize.js'
import { expandSheetRange } from '../domain/excel-sheet.js'
import { batchStamp, systemTimeZone } from '../domain/time.js'
import { applyImportEnvironmentToPid, DEFAULT_IMPORT_ENVIRONMENT, resolveImportEnvironment, type ImportEnvironment } from '../../shared/import-environment.js'
import type { ImportBatchRun, ImportBatchSummary, ImportDuplicate, ImportPreview, ImportResult } from '../../shared/contracts.js'

export type { ImportDuplicate, ImportPreview, ImportResult } from '../../shared/contracts.js'
export type { ImportBatchRun, ImportBatchSummary } from '../../shared/contracts.js'

interface ImportRow { row:number;pid:string;did:string;license:string;sourceBatch:string;payload:Record<string,string> }
interface DuplicateInfo { duplicateWith:'available'|'assigned'|'file'; duplicateLabel:'未分配'|'已分配'|'导入文件内'; existingId:number|null }
interface ParseErrorRow { row:number; pid:string; did:string; license:string; reasonCode:string; reason:string }
type ImportFailureError = Error & { details?: string[]; totalRows?: number; errorRows?: ParseErrorRow[] }

export interface ImportMeta {
  /** Original uploaded file name (multipart part.filename or explicit fields.fileName). */
  fileName?: string
  actor?: string
  clientIp?: string | null
  /** Optional idempotency key: an existing run with this key is returned without re-inserting. */
  runKey?: string | null
  /** Optional explicit batch key override; defaults to `batch:<sourceBatch.trim()>`. */
  batchKey?: string | null
  /** Optional import environment: prod (default) keeps PID, test/dev append `_test`/`_dev`. */
  environment?: ImportEnvironment | string | null
  metadata?: unknown
}

const requiredHeaders=['pid','did','license'] as const

export class ExcelService {
  private readonly batches: ImportBatchService
  constructor(private repo:AuthCodeRepository,audit:AuditService,private timeZone=systemTimeZone(),batches?:ImportBatchService){
    this.batches=batches??new ImportBatchService(repo.database,audit)
  }

  /** Read-only: never creates a batch, writes rows or emits audit logs. */
  preview(buffer:Buffer,sourceBatch='',defaultPid='',environment:ImportEnvironment|string=DEFAULT_IMPORT_ENVIRONMENT):ImportPreview {
    const resolvedEnvironment=resolveImportEnvironment(environment)
    const effectiveBatch=sourceBatch.trim()||this.currentBatch()
    const {rows,batch}=this.parse(buffer,effectiveBatch,defaultPid,resolvedEnvironment)
    const {valid,duplicates}=this.partition(rows)
    const batchKey=resolveBatchKey(batch)
    return {totalRows:rows.length,validCount:valid.length,duplicateCount:duplicates.length,sourceBatch:batch,batchKey,environment:resolvedEnvironment,existingBatch:this.batches.findByKey(batchKey),duplicates}
  }

  /**
   * Imports the workbook as one run of a business batch (`batch:<sourceBatch>`).
   *
   * Success: partition + row inserts + batch/run/row statistics + a single summary audit row all happen
   * in one transaction. Failure (parse/validation or write error): the transaction is rolled back, then
   * a `failed` batch/run with error detail rows and one failed summary audit row is recorded before the
   * original error is re-thrown. No per-license `audit_logs` rows are written anymore.
   */
  import(buffer:Buffer,sourceBatch='',defaultPid='',meta:ImportMeta={}):ImportResult {
    const startedMs=Date.now()
    const environment=resolveImportEnvironment(meta.environment)
    const effectiveBatch=sourceBatch.trim()||this.currentBatch()
    const batchKey=resolveBatchKey(effectiveBatch,meta.batchKey)
    const fileName=String(meta.fileName??'').trim()
    const actor=String(meta.actor??'').trim()
    const clientIp=meta.clientIp?String(meta.clientIp).trim()||null:null
    const runKey=String(meta.runKey??'').trim()||null

    let parsed:{rows:ImportRow[];batch:string}
    try{parsed=this.parse(buffer,effectiveBatch,defaultPid,environment)}
    catch(error){
      this.recordFailure(error,{sourceBatch:effectiveBatch,batchKey,fileName,actor,clientIp,runKey,startedMs,durationMs:Date.now()-startedMs,parsedRows:[]})
      throw error
    }

    const failureRows:{row:number;pid:string;did:string;license:string;reason:string}[]=[]
    try{
      return this.repo.database.transaction(()=>{
        if(runKey){
          const existing=this.batches.findRunByKey(runKey)
          if(existing)return this.resultFromExistingRun(existing.run,existing.batch)
        }
        // Inventory may have changed after preview, so conflicts are checked again in the write transaction.
        const {valid,duplicates,duplicateByRow}=this.partition(parsed.rows)
        const durationMs=Date.now()-startedMs
        const created=this.batches.createOrMergeRun({
          batchKey,sourceBatch:effectiveBatch,runKey,fileName,actor,clientIp,
          totalRows:parsed.rows.length,validCount:valid.length,insertedCount:valid.length,
          skippedCount:duplicates.length,duplicateCount:duplicates.length,errorCount:0,durationMs,metadata:meta.metadata,
        })
        const rowInputs:ImportRowInput[]=[]
        for(const item of parsed.rows){
          const duplicate=duplicateByRow.get(item.row)
          if(duplicate){
            rowInputs.push({rowNumber:item.row,pid:item.pid,did:item.did,license:item.license,outcome:'skipped',reasonCode:`duplicate_${duplicate.duplicateWith}`,reason:duplicate.duplicateLabel,recordId:duplicate.existingId})
            continue
          }
          let record:ReturnType<AuthCodeRepository['create']>
          try{record=this.repo.create({pid:item.pid,did:item.did,license:item.license,payload:item.payload,sourceBatch:effectiveBatch})}
          catch(error){failureRows.push({row:item.row,pid:item.pid,did:item.did,license:item.license,reason:(error as Error).message});throw error}
          rowInputs.push({rowNumber:item.row,pid:item.pid,did:item.did,license:item.license,outcome:'inserted',reasonCode:'inserted',reason:'导入成功',recordId:record.id})
        }
        this.batches.insertRows(created.batch.id,created.run.id,rowInputs)
        const auditLogId=this.batches.recordRunAudit(created.batch,created.run)
        if(auditLogId!==null)this.batches.updateRunAudit(created.run.id,auditLogId)
        return {ok:true as const,totalRows:parsed.rows.length,inserted:valid.length,skipped:duplicates.length,sourceBatch:created.batch.sourceBatch,duplicates,batchId:created.batch.id,batchKey:created.batch.batchKey,runId:created.run.id,runCount:created.batch.runCount,durationMs,status:created.batch.status}
      })
    }catch(error){
      this.recordFailure(error,{sourceBatch:effectiveBatch,batchKey,fileName,actor,clientIp,runKey,startedMs,durationMs:Date.now()-startedMs,parsedRows:parsed.rows,failureRows})
      throw error
    }
  }

  template(){return this.workbook([{pid:'P1001',did:'DID-DEMO-001',license:'LICENSE-DEMO-001'}],'auth_codes_template')}

  private resultFromExistingRun(run:ImportBatchRun,batch:ImportBatchSummary):ImportResult{
    const duplicates:ImportDuplicate[]=this.batches.rowsForRun(run.id).filter(row=>row.outcome==='skipped').map(row=>({
      row:row.rowNumber,pid:row.pid,did:row.did,
      duplicateWith:(row.reasonCode.replace(/^duplicate_/,'')||'file') as ImportDuplicate['duplicateWith'],
      duplicateLabel:row.reason as ImportDuplicate['duplicateLabel'],
    }))
    // A replayed failed run must still read as failed even when it was merged into an older successful batch
    // (where the batch status is `partial`); clients use this to rotate their idempotency key.
    const replayStatus=computeRunStatus(run.errorCount,run.insertedCount)==='failed'?'failed':batch.status
    return {ok:true,totalRows:run.totalRows,inserted:run.insertedCount,skipped:run.skippedCount,sourceBatch:batch.sourceBatch,duplicates,batchId:batch.id,batchKey:batch.batchKey,runId:run.id,runCount:batch.runCount,durationMs:run.durationMs,status:replayStatus}
  }

  /** Records a failed run after rollback. Recording problems never mask the original import error. */
  private recordFailure(error:unknown,ctx:{sourceBatch:string;batchKey:string;fileName:string;actor:string;clientIp:string|null;runKey:string|null;startedMs:number;durationMs:number;parsedRows:ImportRow[];failureRows?:{row:number;pid:string;did:string;license:string;reason:string}[]}){
    try{
      const typed=error as ImportFailureError
      const details=Array.isArray(typed?.details)?typed.details:undefined
      const parsedErrorRows=Array.isArray(typed?.errorRows)?typed.errorRows:[]
      let errorRows:{rowNumber:number;pid:string;did:string;license:string;reason:string;reasonCode:string}[]=[]
      if(ctx.failureRows?.length){
        errorRows=ctx.failureRows.map(row=>({...row,rowNumber:row.row,reasonCode:'import_error'}))
      }else if(parsedErrorRows.length){
        errorRows=parsedErrorRows.map(row=>({rowNumber:row.row,pid:row.pid,did:row.did,license:row.license,reason:row.reason,reasonCode:row.reasonCode||'validation_error'}))
      }else if(details?.length){
        errorRows=details.map((detail,index)=>{const match=/^第\s*(\d+)\s*行[：:]\s*(.*)$/s.exec(detail);return{rowNumber:match?Number(match[1]):index+1,pid:'',did:'',license:'',reason:match?match[2]:detail,reasonCode:'validation_error'}})
      }else{
        errorRows=[{rowNumber:0,pid:'',did:'',license:'',reason:typed?.message??String(error),reasonCode:'import_error'}]
      }
      if(!errorRows.length)errorRows=[{rowNumber:0,pid:'',did:'',license:'',reason:typed?.message??String(error),reasonCode:'import_error'}]
      const rawTotal=Number(typed?.totalRows??ctx.parsedRows.length)
      const totalRows=Math.max(rawTotal,errorRows.length),errorCount=errorRows.length,validCount=Math.max(0,totalRows-errorCount)
      this.repo.database.transaction(()=>{
        if(ctx.runKey&&this.batches.findRunByKey(ctx.runKey))return
        const created=this.batches.createOrMergeRun({
          batchKey:ctx.batchKey,sourceBatch:ctx.sourceBatch,runKey:ctx.runKey,fileName:ctx.fileName,actor:ctx.actor,clientIp:ctx.clientIp,
          totalRows,validCount,insertedCount:0,skippedCount:0,duplicateCount:0,errorCount,durationMs:ctx.durationMs,metadata:{failed:true},
        })
        this.batches.insertRows(created.batch.id,created.run.id,errorRows.map(row=>({rowNumber:row.rowNumber,pid:row.pid,did:row.did,license:row.license||null,outcome:'error',reasonCode:row.reasonCode,reason:row.reason})))
        const auditLogId=this.batches.recordRunAudit(created.batch,created.run)
        if(auditLogId!==null)this.batches.updateRunAudit(created.run.id,auditLogId)
      })
    }catch(recordError){
      console.error('记录导入失败批次时出错：',recordError)
    }
  }

  private parse(buffer:Buffer,sourceBatch:string,defaultPid:string,environment:ImportEnvironment){
    const workbook=XLSX.read(buffer,{type:'buffer'});const sheet=workbook.Sheets[workbook.SheetNames[0]]
    if(!sheet){const error=new Error('Excel 中没有工作表') as ImportFailureError;error.totalRows=0;throw error}
    // 第三方工具生成的 xlsx 可能声明了偏小的 dimension，先按真实单元格校正范围，避免丢行。
    expandSheetRange(sheet)
    const rawRows=XLSX.utils.sheet_to_json<Record<string,unknown>>(sheet,{defval:''})
    if(!rawRows.length){const error=new Error('Excel 中没有可导入的数据') as ImportFailureError;error.totalRows=0;throw error}
    const headerMap=new Map(Object.keys(rawRows[0]).map(header=>[header.trim().toLowerCase(),header]))
    const missing=requiredHeaders.filter(header=>!headerMap.has(header)&&!(header==='pid'&&defaultPid.trim()))
    if(missing.length){const error=new Error(`导入文件缺少必填列：${missing.join('、')}`) as ImportFailureError;error.totalRows=0;throw error}
    const batch=sourceBatch.trim()||this.currentBatch()
    const rows:ImportRow[]=[];const errors:string[]=[];const errorRows:ParseErrorRow[]=[]
    rawRows.forEach((raw,index)=>{
      const rowNumber=index+2
      try{
        const core=Object.fromEntries(requiredHeaders.map(name=>[name,name==='pid'&&!headerMap.has(name)?defaultPid.trim():String(raw[headerMap.get(name)!]??'').trim()])) as Record<typeof requiredHeaders[number],string>
        const pid=normalizePid(applyImportEnvironmentToPid(core.pid,environment));if(!core.did)throw new Error('did 不能为空');if(!core.license)throw new Error('license 不能为空')
        const payload:Record<string,string>={}
        for(const [header,value] of Object.entries(raw)){if(requiredHeaders.includes(header.trim().toLowerCase() as typeof requiredHeaders[number]))continue;payload[header.trim()]=String(value??'').trim()}
        rows.push({row:rowNumber,pid,did:core.did,license:core.license,sourceBatch:batch,payload})
      }catch(error){
        const message=(error as Error).message;errors.push(`第 ${rowNumber} 行：${message}`)
        const read=(name:string)=>{const header=headerMap.get(name);if(header)return String(raw[header]??'').trim();return name==='pid'?defaultPid.trim():''}
        errorRows.push({row:rowNumber,pid:read('pid'),did:read('did'),license:read('license'),reasonCode:'validation_error',reason:message})
      }
    })
    if(errors.length){const error=new Error('导入校验失败') as ImportFailureError;error.details=errors;error.totalRows=rawRows.length;error.errorRows=errorRows;throw error}
    return {rows,batch}
  }

  private partition(rows:ImportRow[]){
    const valid:ImportRow[]=[];const duplicates:ImportDuplicate[]=[];const duplicateByRow=new Map<number,DuplicateInfo>();const seen=new Set<string>()
    for(const item of rows){
      const key=`${item.pid}\u0000${item.did}`;const existing=this.repo.findByPidDid(item.pid,item.did)
      let duplicate:DuplicateInfo|null=null
      if(existing)duplicate={duplicateWith:existing.status,duplicateLabel:existing.status==='assigned'?'已分配':'未分配',existingId:existing.id}
      else if(seen.has(key))duplicate={duplicateWith:'file',duplicateLabel:'导入文件内',existingId:null}
      if(duplicate){
        duplicates.push({row:item.row,pid:item.pid,did:item.did,duplicateWith:duplicate.duplicateWith,duplicateLabel:duplicate.duplicateLabel})
        duplicateByRow.set(item.row,duplicate)
        continue
      }
      seen.add(key);valid.push(item)
    }
    return {valid,duplicates,duplicateByRow}
  }

  private currentBatch(){return batchStamp(new Date(),this.timeZone)}
  private workbook(rows:unknown[],name:string){const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.json_to_sheet(rows),name);return XLSX.write(book,{type:'buffer',bookType:'xlsx'}) as Buffer}
}
