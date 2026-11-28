const {json,parseBody,bearer}=require('./http.cjs');
const {normalizeE164}=require('./phone.cjs');
const DemoAccount=require('./facility-demo-account.cjs');
const {requireActiveFacility}=require('./facility-access.cjs');
const EMS=require('../../../nexus-ems-roles.js');
const MockDriverPractice=require('./mock-driver-practice.cjs');
const ROLES=['ADMIN','DISPATCHER','DRIVER','FACILITY','STAFF','BILLING','QA','EXECUTIVE','PATIENT','CARETAKER',...Object.keys(require('../../../nexus-ems-roles.js'))];
const FUNCTIONS={ADMINISTRATION:'Administration',DISPATCH:'Dispatch',DRIVING:'Driving',PATIENT_CARE:'Patient care',FACILITY_COORDINATION:'Facility coordination',BILLING:'Billing',QUALITY_REVIEW:'Quality review',OPERATIONS:'Operations',CARE_SUPPORT:'Care support'};
const clean=v=>String(v??'').trim();
const dateValue=v=>v instanceof Date?v.toISOString().slice(0,10):clean(v).slice(0,10);
function operatingClock(now=new Date()){
 const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now).map(p=>[p.type,p.value]));
 const date=`${parts.year}-${parts.month}-${parts.day}`,time=`${parts.hour}:${parts.minute}`;
 return {date,time,weekday:new Date(`${date}T12:00:00Z`).getUTCDay()||7};
}
function validDate(v){return /^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(`${v}T12:00:00Z`))&&new Date(`${v}T12:00:00Z`).toISOString().slice(0,10)===v;}
function parseSchedule(body){
 const startTime=clean(body.startTime),endTime=clean(body.endTime),effectiveStartDate=clean(body.effectiveStartDate)||operatingClock().date,effectiveEndDate=clean(body.effectiveEndDate)||null;
 const weekdays=Array.isArray(body.weekdays)?[...new Set(body.weekdays.map(Number))].sort((a,b)=>a-b):[];
 const fail=message=>{throw Object.assign(new Error(message),{statusCode:400});};
 if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(endTime)||endTime<=startTime)fail('Choose valid shift times; end time must be later on the same day.');
 if(!validDate(effectiveStartDate)||(effectiveEndDate&&(!validDate(effectiveEndDate)||effectiveEndDate<effectiveStartDate)))fail('Choose valid effective dates; the end date must be on or after the start date.');
 if(!weekdays.length||weekdays.some(day=>!Number.isInteger(day)||day<1||day>7))fail('Select at least one valid weekday.');
 return {startTime,endTime,effectiveStartDate,effectiveEndDate,weekdays};
}
function mapUser(u){const demoOnly=DemoAccount.isDemoUser(u),roles=demoOnly?['FACILITY']:[...new Set([u.access_title||u.role,u.role,...(u.approved_roles||[]),'PATIENT'])];
 // Facility managers carry their full facility set for admin read-back:
 // primary scope first, then the user_facilities links (the list query and
 // the update path supply them name-ordered in linked_facilities).
 const facilityCodes=[];if(u.role==='FACILITY'){if(u.scope_id)facilityCodes.push(u.scope_id);if(Array.isArray(u.linked_facilities))for(const code of u.linked_facilities){const c=clean(code);if(c&&!facilityCodes.includes(c))facilityCodes.push(c);}}
 return {id:String(u.id),userCode:u.user_code,email:u.email,name:u.display_name,phone:u.phone||'',role:u.access_title||u.role,accessRole:u.role,scopeId:u.scope_id||'',facilityCodes,demoOnly,loginUrl:demoOnly?'/facility-demo.html':EMS.access[u.access_title]?.url||null,functions:u.functions||[],roles:roles.includes('ADMIN')?ROLES:roles,active:u.active,employeeActive:u.employee_active??null,createdAt:u.created_at};}
function createUserManager({query,getPool,requireUser,audit}){
 async function transaction(work){
  const client=await getPool().connect();
  try{await client.query('BEGIN');const result=await work(client.query.bind(client));await client.query('COMMIT');return result;}
  catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
 }
 async function findUser(q,key,lock=false){return (await q(`SELECT * FROM users WHERE id::text=$1 OR user_code=upper($1) OR lower(email)=lower($1) ${lock?'FOR UPDATE':''}`,[key])).rows[0];}
 async function ensureEmployee(q,user){
  const found=await q('SELECT * FROM employees WHERE user_id=$1 OR lower(email)=lower($2) ORDER BY user_id NULLS LAST,created_at LIMIT 1 FOR UPDATE',[user.id,user.email]);
  if(found.rows[0]){
   const employee=found.rows[0];
   if(employee.user_id&&String(employee.user_id)!==String(user.id))throw Object.assign(new Error('This workforce profile belongs to another account.'),{statusCode:409});
   return (await q(`UPDATE employees SET user_id=$2,role='DRIVER',display_name=$3,email=$4,phone=$5,updated_at=now() WHERE id=$1 RETURNING *`,[employee.id,user.id,user.display_name,user.email,user.phone])).rows[0];
  }
  return (await q(`INSERT INTO employees(user_id,employee_code,role,display_name,email,phone,active,timezone) VALUES($1,$2,'DRIVER',$3,$4,$5,true,'America/New_York') RETURNING *`,[user.id,user.user_code,user.display_name,user.email,user.phone])).rows[0];
 }
 async function schedules(event){
  const params=event.queryStringParameters||{},key=clean(params.driverId||params.driverEmail),activeOnly=params.activeOnly!=='false';
  const rows=await query(`SELECT e.id AS employee_id,e.employee_code,e.display_name,e.email,e.role,u.id AS user_id,u.user_code,
   (e.active AND COALESCE(u.active,false)) AS account_active,es.id AS shift_id,es.assignment_role,es.weekday_iso,
   es.start_time::text,es.end_time::text,es.effective_start_date,es.effective_end_date,es.active,es.notes,es.updated_at
   FROM employees e JOIN employee_shifts es ON es.employee_id=e.id LEFT JOIN users u ON e.user_id=u.id
   WHERE es.assignment_role='DRIVER' AND ($1='' OR u.id::text=$1 OR u.user_code=upper($1) OR lower(e.email)=lower($1))
   AND (NOT $2::boolean OR (es.active=true AND (es.effective_end_date IS NULL OR es.effective_end_date >= $3::date)))
   ORDER BY e.display_name,es.effective_start_date DESC,es.weekday_iso,es.start_time LIMIT 2000`,[key,activeOnly,operatingClock().date]);
  return json(200,{schedules:rows.rows.map(r=>({...r,effective_start_date:dateValue(r.effective_start_date),effective_end_date:r.effective_end_date?dateValue(r.effective_end_date):null}))});
 }
 async function saveSchedule(body,me){
  const key=clean(body.driverId||body.driverEmail),spec=parseSchedule(body),shiftIds=Array.isArray(body.shiftIds)?[...new Set(body.shiftIds.map(String))]:[];
  if(!key)return json(400,{error:'Select a driver.'});
  const saved=await transaction(async q=>{
   const user=await findUser(q,key,true);if(!user)throw Object.assign(new Error('Driver account not found.'),{statusCode:404});
   const driverAccess=user.role==='DRIVER'||(await q("SELECT 1 FROM user_role_requests WHERE user_id=$1 AND role='DRIVER' AND status='APPROVED'",[user.id])).rows.length>0;
   if(!driverAccess)throw Object.assign(new Error('This user does not have driver access.'),{statusCode:409});
   const employee=await ensureEmployee(q,user);
   if(shiftIds.length){
    const selected=await q("SELECT id FROM employee_shifts WHERE employee_id=$1 AND assignment_role='DRIVER' AND id::text=ANY($2::text[]) FOR UPDATE",[employee.id,shiftIds]);
    if(selected.rows.length!==shiftIds.length)throw Object.assign(new Error('The selected schedule has changed. Refresh and try again.'),{statusCode:409});
   }
   // Revise only the selected pattern; adding coverage preserves every existing schedule.
   if(shiftIds.length)await q(`UPDATE employee_shifts SET
    active=CASE WHEN effective_start_date >= $2::date THEN false ELSE active END,
    effective_end_date=CASE WHEN effective_start_date < $2::date THEN LEAST(COALESCE(effective_end_date,$2::date-1),$2::date-1) ELSE effective_end_date END,updated_at=now()
    WHERE employee_id=$1 AND assignment_role='DRIVER' AND active=true
    AND id::text=ANY($3::text[]) AND (effective_end_date IS NULL OR effective_end_date >= $2::date)`,[employee.id,spec.effectiveStartDate,shiftIds]);
   const overlaps=await q(`SELECT 1 FROM employee_shifts WHERE employee_id=$1 AND assignment_role='DRIVER' AND active=true
    AND weekday_iso=ANY($2::int[]) AND start_time < $4::time AND end_time > $3::time
    AND effective_start_date <= COALESCE($6::date,'infinity'::date) AND COALESCE(effective_end_date,'infinity'::date) >= $5::date LIMIT 1`,[employee.id,spec.weekdays,spec.startTime,spec.endTime,spec.effectiveStartDate,spec.effectiveEndDate]);
   if(overlaps.rows.length)throw Object.assign(new Error('This shift overlaps another active schedule. Edit that schedule or choose another time.'),{statusCode:409});
   const created=[];
   for(const day of spec.weekdays){created.push((await q(`INSERT INTO employee_shifts(employee_id,assignment_role,weekday_iso,start_time,end_time,effective_start_date,effective_end_date,active,notes)
    VALUES($1,'DRIVER',$2,$3::time,$4::time,$5::date,$6::date,true,$7)
    ON CONFLICT(employee_id,assignment_role,weekday_iso,start_time,end_time,effective_start_date)
    DO UPDATE SET active=true,effective_end_date=EXCLUDED.effective_end_date,notes=EXCLUDED.notes,updated_at=now() RETURNING *`,[employee.id,day,spec.startTime,spec.endTime,spec.effectiveStartDate,spec.effectiveEndDate,`Updated by ${me.user_code||me.email}`])).rows[0]);}
   return {driver:mapUser(user),schedule:{...spec,created}};
  });
  await audit('USER',saved.driver.id,'SCHEDULE_UPDATED',{userCode:saved.driver.userCode,...spec,by:me.user_code||me.email});
  return json(200,{ok:true,...saved});
 }
 async function toggleSchedule(body,me){
  const ids=Array.isArray(body.shiftIds)?[...new Set(body.shiftIds.map(String))]:[];
  if(!ids.length||ids.length>7||typeof body.active!=='boolean')return json(400,{error:'Select a schedule and its active status.'});
  const result=await transaction(async q=>{
   const first=await q('SELECT employee_id FROM employee_shifts WHERE id::text=$1',[ids[0]]);
   if(!first.rows.length)throw Object.assign(new Error('Schedule not found.'),{statusCode:404});
   const employeeId=first.rows[0].employee_id;
   await q('SELECT id FROM employees WHERE id=$1 FOR UPDATE',[employeeId]);
   const found=await q("SELECT * FROM employee_shifts WHERE employee_id=$1 AND assignment_role='DRIVER' AND id::text=ANY($2::text[]) FOR UPDATE",[employeeId,ids]);
   if(found.rows.length!==ids.length)throw Object.assign(new Error('Select shifts from the same driver.'),{statusCode:400});
   if(body.active){
    if(found.rows.some(r=>r.effective_end_date&&dateValue(r.effective_end_date)<operatingClock().date))throw Object.assign(new Error('This schedule has ended. Edit its effective dates to use it again.'),{statusCode:409});
    const conflicts=await q(`SELECT 1 FROM employee_shifts other JOIN employee_shifts selected ON selected.employee_id=other.employee_id
     AND selected.weekday_iso=other.weekday_iso AND selected.start_time<other.end_time AND selected.end_time>other.start_time
     AND selected.effective_start_date<=COALESCE(other.effective_end_date,'infinity'::date) AND COALESCE(selected.effective_end_date,'infinity'::date)>=other.effective_start_date
     WHERE selected.id::text=ANY($1::text[]) AND other.active=true AND other.id::text<>ALL($1::text[]) LIMIT 1`,[ids]);
    if(conflicts.rows.length)throw Object.assign(new Error('Another active schedule covers these times. Edit or deactivate it first.'),{statusCode:409});
   }
   await q('UPDATE employee_shifts SET active=$2,updated_at=now() WHERE id::text=ANY($1::text[])',[ids,body.active]);
   return {employeeId,shiftIds:ids,active:body.active};
  });
  await audit('EMPLOYEE',result.employeeId,body.active?'SCHEDULE_ACTIVATED':'SCHEDULE_DEACTIVATED',{...result,by:me.user_code||me.email});
  return json(200,{ok:true,...result});
 }
 const MIN_ADVANCE_DAYS=14;
 function addDays(dateStr,days){const d=new Date(`${dateStr}T12:00:00Z`);d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);}
 function mapScheduleRequest(r){return {id:String(r.id),driverId:String(r.user_id),driverName:r.display_name||'',driverEmail:r.email||'',userCode:r.user_code||'',weekdays:(r.weekdays||[]).map(Number),startTime:String(r.start_time).slice(0,5),endTime:String(r.end_time).slice(0,5),effectiveStartDate:dateValue(r.effective_start_date),effectiveEndDate:r.effective_end_date?dateValue(r.effective_end_date):null,status:r.status,late:!!r.late,notes:r.notes||'',decisionNote:r.decision_note||'',decidedBy:r.decided_by||'',decidedAt:r.decided_at||null,approvedShiftIds:r.approved_shift_ids||[],createdAt:r.created_at,updatedAt:r.updated_at};}
 async function ownEmployee(q,me){
  const user=(await q('SELECT * FROM users WHERE id=$1',[me.id])).rows[0];
  if(!user)throw Object.assign(new Error('Account not found.'),{statusCode:404});
  return {user,employee:await ensureEmployee(q,user)};
 }
 async function activeShiftOverlap(q,employeeId,spec){
  return (await q(`SELECT 1 FROM employee_shifts WHERE employee_id=$1 AND assignment_role='DRIVER' AND active=true
   AND weekday_iso=ANY($2::int[]) AND start_time < $4::time AND end_time > $3::time
   AND effective_start_date <= COALESCE($6::date,'infinity'::date) AND COALESCE(effective_end_date,'infinity'::date) >= $5::date LIMIT 1`,[employeeId,spec.weekdays,spec.startTime,spec.endTime,spec.effectiveStartDate,spec.effectiveEndDate])).rows.length>0;
 }
 async function requestConflict(q,employeeId,spec,excludeRequestId){
  if(await activeShiftOverlap(q,employeeId,spec))return 'This overlaps one of your approved schedules. Choose another time, or ask dispatch to change the approved schedule.';
  const pending=await q(`SELECT 1 FROM driver_schedule_requests WHERE employee_id=$1 AND status='PENDING' AND ($7='' OR id::text<>$7)
   AND weekdays && $2::int[] AND start_time < $4::time AND end_time > $3::time
   AND effective_start_date <= COALESCE($6::date,'infinity'::date) AND COALESCE(effective_end_date,'infinity'::date) >= $5::date LIMIT 1`,[employeeId,spec.weekdays,spec.startTime,spec.endTime,spec.effectiveStartDate,spec.effectiveEndDate,excludeRequestId||'']);
  if(pending.rows.length)return 'This overlaps another schedule request you already have pending. Edit or withdraw that request first.';
  return null;
 }
 async function myScheduleRequests(me){
  const clock=operatingClock(),minRegularDate=addDays(clock.date,MIN_ADVANCE_DAYS);
  const employee=(await query('SELECT * FROM employees WHERE user_id=$1 ORDER BY created_at LIMIT 1',[me.id])).rows[0];
  let requests=[],approvedSchedules=[];
  if(employee){
   const rr=await query(`SELECT r.*,u.display_name,u.email,u.user_code FROM driver_schedule_requests r JOIN users u ON u.id=r.user_id WHERE r.user_id=$1 ORDER BY r.created_at DESC LIMIT 100`,[me.id]);
   requests=rr.rows.map(mapScheduleRequest);
   const sr=await query(`SELECT es.id AS shift_id,es.weekday_iso,es.start_time::text,es.end_time::text,es.effective_start_date,es.effective_end_date,es.active FROM employee_shifts es WHERE es.employee_id=$1 AND es.assignment_role='DRIVER' ORDER BY es.effective_start_date DESC,es.weekday_iso,es.start_time LIMIT 500`,[employee.id]);
   approvedSchedules=sr.rows.map(r=>({...r,effective_start_date:dateValue(r.effective_start_date),effective_end_date:r.effective_end_date?dateValue(r.effective_end_date):null}));
  }
  return json(200,{today:clock.date,minRegularDate,minAdvanceDays:MIN_ADVANCE_DAYS,requests,approvedSchedules});
 }
 async function submitScheduleRequest(body,me,requestId){
  const spec=parseSchedule(body),notes=clean(body.notes).slice(0,500);
  const saved=await transaction(async q=>{
   const {user,employee}=await ownEmployee(q,me);
   await q('SELECT id FROM employees WHERE id=$1 FOR UPDATE',[employee.id]);
   if(requestId){
    const current=(await q('SELECT * FROM driver_schedule_requests WHERE id::text=$1 AND user_id=$2 FOR UPDATE',[requestId,me.id])).rows[0];
    if(!current)throw Object.assign(new Error('Schedule request not found.'),{statusCode:404});
    if(current.status!=='PENDING')throw Object.assign(new Error('Only a pending request can be changed. This one has already been decided.'),{statusCode:409});
   }
   const conflict=await requestConflict(q,employee.id,spec,requestId);
   if(conflict)throw Object.assign(new Error(conflict),{statusCode:409});
   const late=spec.effectiveStartDate<addDays(operatingClock().date,MIN_ADVANCE_DAYS);
   const row=requestId
    ?(await q(`UPDATE driver_schedule_requests SET weekdays=$2,start_time=$3::time,end_time=$4::time,effective_start_date=$5::date,effective_end_date=$6::date,late=$7,notes=$8,updated_at=now() WHERE id::text=$1 RETURNING *`,[requestId,spec.weekdays,spec.startTime,spec.endTime,spec.effectiveStartDate,spec.effectiveEndDate,late,notes||null])).rows[0]
    :(await q(`INSERT INTO driver_schedule_requests(user_id,employee_id,weekdays,start_time,end_time,effective_start_date,effective_end_date,late,notes) VALUES($1,$2,$3,$4::time,$5::time,$6::date,$7::date,$8,$9) RETURNING *`,[user.id,employee.id,spec.weekdays,spec.startTime,spec.endTime,spec.effectiveStartDate,spec.effectiveEndDate,late,notes||null])).rows[0];
   return {...row,display_name:user.display_name,email:user.email,user_code:user.user_code};
  });
  await audit('USER',String(me.id),requestId?'SCHEDULE_REQUEST_UPDATED':'SCHEDULE_REQUEST_SUBMITTED',{requestId:String(saved.id),...spec,late:!!saved.late,by:me.user_code||me.email});
  return json(requestId?200:201,{ok:true,request:mapScheduleRequest(saved)});
 }
 async function withdrawScheduleRequest(requestId,me){
  const updated=(await query(`UPDATE driver_schedule_requests SET status='WITHDRAWN',updated_at=now() WHERE id::text=$1 AND user_id=$2 AND status='PENDING' RETURNING id`,[requestId,me.id])).rows[0];
  if(!updated)return json(404,{error:'Pending schedule request not found.'});
  await audit('USER',String(me.id),'SCHEDULE_REQUEST_WITHDRAWN',{requestId,by:me.user_code||me.email});
  return json(200,{ok:true,id:requestId,status:'WITHDRAWN'});
 }
 async function listScheduleRequests(event){
  const params=event.queryStringParameters||{},status=clean(params.status||'PENDING').toUpperCase();
  if(!['PENDING','APPROVED','DECLINED','WITHDRAWN','ALL'].includes(status))return json(400,{error:'Choose a valid request status.'});
  const rows=await query(`SELECT r.*,u.display_name,u.email,u.user_code FROM driver_schedule_requests r JOIN users u ON u.id=r.user_id
   WHERE ($1='ALL' OR r.status=$1) ORDER BY CASE WHEN r.status='PENDING' THEN 0 ELSE 1 END,r.created_at DESC LIMIT 500`,[status]);
  return json(200,{requests:rows.rows.map(mapScheduleRequest)});
 }
 async function decideScheduleRequest(requestId,body,me){
  const decision=clean(body.decision).toUpperCase();
  if(!['APPROVE','DECLINE'].includes(decision))return json(400,{error:'Choose Approve or Decline.'});
  const decisionNote=clean(body.note).slice(0,500),by=me.user_code||me.email;
  const decided=await transaction(async q=>{
   const request=(await q('SELECT * FROM driver_schedule_requests WHERE id::text=$1 FOR UPDATE',[requestId])).rows[0];
   if(!request)throw Object.assign(new Error('Schedule request not found.'),{statusCode:404});
   if(request.status!=='PENDING')throw Object.assign(new Error('This request has already been decided.'),{statusCode:409});
   if(decision==='DECLINE')return {...(await q(`UPDATE driver_schedule_requests SET status='DECLINED',decision_note=$2,decided_by=$3,decided_at=now(),updated_at=now() WHERE id=$1 RETURNING *`,[request.id,decisionNote||null,by])).rows[0]};
   const user=(await q('SELECT * FROM users WHERE id=$1 FOR UPDATE',[request.user_id])).rows[0];
   if(!user)throw Object.assign(new Error('Driver account not found.'),{statusCode:404});
   const employee=await ensureEmployee(q,user);
   const spec={weekdays:(request.weekdays||[]).map(Number),startTime:String(request.start_time).slice(0,5),endTime:String(request.end_time).slice(0,5),effectiveStartDate:dateValue(request.effective_start_date),effectiveEndDate:request.effective_end_date?dateValue(request.effective_end_date):null};
   if(await activeShiftOverlap(q,employee.id,spec))throw Object.assign(new Error('This request now overlaps an approved schedule for this driver. Decline it, or adjust the approved schedule first.'),{statusCode:409});
   const created=[];
   for(const day of spec.weekdays){created.push((await q(`INSERT INTO employee_shifts(employee_id,assignment_role,weekday_iso,start_time,end_time,effective_start_date,effective_end_date,active,notes)
    VALUES($1,'DRIVER',$2,$3::time,$4::time,$5::date,$6::date,true,$7)
    ON CONFLICT(employee_id,assignment_role,weekday_iso,start_time,end_time,effective_start_date)
    DO UPDATE SET active=true,effective_end_date=EXCLUDED.effective_end_date,notes=EXCLUDED.notes,updated_at=now() RETURNING *`,[employee.id,day,spec.startTime,spec.endTime,spec.effectiveStartDate,spec.effectiveEndDate,`Driver schedule request approved by ${by}`])).rows[0]);}
   const updated=(await q(`UPDATE driver_schedule_requests SET status='APPROVED',decision_note=$2,decided_by=$3,decided_at=now(),approved_shift_ids=$4,updated_at=now() WHERE id=$1 RETURNING *`,[request.id,decisionNote||null,by,created.map(r=>String(r.id))])).rows[0];
   return {...updated,display_name:user.display_name,email:user.email,user_code:user.user_code};
  });
  await audit('USER',String(decided.user_id),decision==='APPROVE'?'SCHEDULE_REQUEST_APPROVED':'SCHEDULE_REQUEST_DECLINED',{requestId,by});
  return json(200,{ok:true,request:mapScheduleRequest(decided)});
 }
 async function updateUser(key,body,me){
  const allowed=['name','phone','role','scopeId','additionalFacilityCodes','functions','active'];
  if(!allowed.some(k=>Object.hasOwn(body,k)))return json(400,{error:'No account changes supplied.'});
  if(Object.hasOwn(body,'additionalFacilityCodes')&&(!Array.isArray(body.additionalFacilityCodes)||body.additionalFacilityCodes.some(c=>typeof c!=='string')))return json(400,{error:'Choose valid additional facilities.'});
  if(Object.hasOwn(body,'active')&&typeof body.active!=='boolean')return json(400,{error:'Active status must be true or false.'});
  if(Object.hasOwn(body,'name')&&(!clean(body.name)||clean(body.name).length>160))return json(400,{error:'Enter a name of up to 160 characters.'});
  if(Object.hasOwn(body,'phone')&&!normalizeE164(body.phone))return json(400,{error:'Enter a valid international phone number.'});
  if(Object.hasOwn(body,'role')&&!ROLES.includes(body.role))return json(400,{error:'Choose a valid role.'});
  if(Object.hasOwn(body,'functions')&&(!Array.isArray(body.functions)||body.functions.some(f=>!Object.hasOwn(FUNCTIONS,f))))return json(400,{error:'Choose valid operational functions.'});
  const user=await transaction(async q=>{
   const current=await findUser(q,key,true);if(!current)throw Object.assign(new Error('User not found.'),{statusCode:404});
   if(DemoAccount.isDemoUser(current)&&((body.role&&body.role!=='FACILITY')||(Object.hasOwn(body,'scopeId')&&body.scopeId!==DemoAccount.SCOPE)))throw Object.assign(Error('This presentation account must retain its demo-only facility role and scope.'),{statusCode:400});
   if(String(current.id)===String(me.id)&&(body.active===false||(body.role&&body.role!==current.role)))throw Object.assign(new Error('Use another administrator account to change your own access.'),{statusCode:409});
   const next={...current,display_name:Object.hasOwn(body,'name')?clean(body.name):current.display_name,phone:Object.hasOwn(body,'phone')?normalizeE164(body.phone):current.phone,role:body.role||current.role,
    scope_id:Object.hasOwn(body,'scopeId')?clean(body.scopeId)||null:current.scope_id,functions:body.functions?[...new Set(body.functions)]:current.functions,active:body.active??current.active};
   next.access_title=body.role?(EMS.access[body.role]?body.role:null):current.access_title||null;
   next.role=EMS.access[next.role]?.role||next.role;
   if(next.role==='DRIVER'&&!next.scope_id)next.scope_id=(await q("SELECT scope_id FROM user_role_requests WHERE user_id=$1 AND role='DRIVER' AND status='APPROVED' LIMIT 1",[current.id])).rows[0]?.scope_id||current.user_code;
   if(next.role==='FACILITY'&&next.active&&!DemoAccount.isDemoUser(current))await requireActiveFacility(q,next.scope_id);
   // Additional facilities are validated like the primary: every code must
   // name an active facility. The primary itself is dropped from the list.
   const hasAdditionals=Object.hasOwn(body,'additionalFacilityCodes');
   let additionals=null;
   if(hasAdditionals&&next.role==='FACILITY'&&!DemoAccount.isDemoUser(current)){
    additionals=[...new Set(body.additionalFacilityCodes.map(clean).filter(Boolean))].filter(code=>code!==next.scope_id);
    for(const code of additionals)await requireActiveFacility(q,code);
   }
   const changed=(await q('UPDATE users SET display_name=$2,phone=$3,role=$4,scope_id=$5,functions=$6,active=$7,access_title=$8,updated_at=now() WHERE id=$1 RETURNING *',[current.id,next.display_name,next.phone,next.role,next.scope_id,next.functions,next.active,next.access_title])).rows[0];
   // Also update approved scopes and every live session's access on its next request.
   if(next.role===current.role&&next.scope_id!==current.scope_id)await q("UPDATE user_role_requests SET scope_id=$3 WHERE user_id=$1 AND role=$2 AND status='APPROVED'",[current.id,next.role,next.scope_id]);
   // Keep the multi-facility link set in step with the primary scope, so a
   // manager granted or moved here can open that facility alongside any
   // others already linked. The demo scope is not a facilities row, so it
   // never gets a link. When the caller supplies additionalFacilityCodes the
   // link set is synchronized to exactly the primary plus those facilities;
   // when the field is absent the links are left as they are (the primary
   // link insert below still applies on a grant or scope move).
   if(next.role==='FACILITY'&&!DemoAccount.isDemoUser(current)){
    if(additionals){
     const keep=[...new Set([next.scope_id,...additionals].filter(Boolean))];
     await q('DELETE FROM user_facilities WHERE user_id=$1 AND NOT (facility_code=ANY($2::text[]))',[current.id,keep]);
     for(const code of keep)await q('INSERT INTO user_facilities(user_id,facility_code) VALUES($1,$2) ON CONFLICT DO NOTHING',[current.id,code]);
    }else if(next.scope_id)await q('INSERT INTO user_facilities(user_id,facility_code) VALUES($1,$2) ON CONFLICT DO NOTHING',[current.id,next.scope_id]);
    changed.linked_facilities=(await q('SELECT uf.facility_code FROM user_facilities uf JOIN facilities f ON f.facility_code=uf.facility_code WHERE uf.user_id=$1 ORDER BY f.name,uf.facility_code',[current.id])).rows.map(r=>r.facility_code);
   }
   if(!next.active)await q('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',[current.id]);
   if(DemoAccount.isDemoUser(current)&&Object.hasOwn(body,'active'))await DemoAccount.revokeDemoSessions(q);
   if(Object.hasOwn(body,'active'))await q('UPDATE employees SET active=$2,updated_at=now() WHERE user_id=$1',[current.id,next.active]);
   if(next.role!==current.role&&current.role!=='PATIENT')await q("UPDATE user_role_requests SET status='REJECTED',reviewed_at=now() WHERE user_id=$1 AND role=$2 AND status='APPROVED'",[current.id,current.role]);
   await q('UPDATE employees SET display_name=$2,email=$3,phone=$4,updated_at=now() WHERE user_id=$1',[current.id,next.display_name,next.email,next.phone]);
   if(next.role==='DRIVER')await ensureEmployee(q,changed);
   return mapUser(changed);
  });
  await audit('USER',user.id,Object.hasOwn(body,'active')?(user.active?'ACTIVATED':'DEACTIVATED'):'PROFILE_UPDATED',{userCode:user.userCode,changes:body,by:me.user_code||me.email});
  return json(200,{user});
 }
 return async function handle(event,p,method){
  if(p[0]==='driver'&&p[1]==='schedule'&&method==='GET'){
   const me=await requireUser(bearer(event),['DRIVER','ADMIN']);
   const clock=operatingClock();
   const coverage=await query(`SELECT es.*,e.active AS employee_active FROM employees e JOIN employee_shifts es ON es.employee_id=e.id
    WHERE e.user_id=$1 AND e.role='DRIVER' AND es.assignment_role='DRIVER' AND es.active=true
    AND es.weekday_iso=$2 AND es.start_time<=$3::time AND es.end_time>$3::time AND es.effective_start_date<=$4::date
    AND (es.effective_end_date IS NULL OR es.effective_end_date>=$4::date) ORDER BY es.start_time LIMIT 1`,[me.id,clock.weekday,clock.time,clock.date]);
   const shift=coverage.rows[0];
   let mockPracticeAvailable=false;
   if(MockDriverPractice.canPractice(me)){
    const assignedMock=await query(`SELECT EXISTS(SELECT 1 FROM bookings WHERE driver_user_id=$1 AND (upper(booking_source)='MOCK' OR upper(status)='MOCK')) AS available`,[me.id]);
    mockPracticeAvailable=assignedMock.rows[0]?.available===true;
   }
   return json(200,{userCode:me.user_code,available:!!shift?.employee_active,mockPracticeAvailable,...(mockPracticeAvailable?{mockPracticeLabel:'Mock troubleshooting available anytime'}:{}),date:clock.date,time:clock.time,timezone:'America/New_York',shift:shift?{startTime:String(shift.start_time).slice(0,5),endTime:String(shift.end_time).slice(0,5)}:null});
  }
  if(p[0]==='driver'&&p[1]==='schedule-requests'){
   if(p.length===2&&method==='GET'){const me=await requireUser(bearer(event),['DRIVER','ADMIN']);return myScheduleRequests(me);}
   if(p.length===2&&method==='POST'){const me=await requireUser(bearer(event),['DRIVER']);return submitScheduleRequest(parseBody(event),me,null);}
   if(p.length===3&&method==='PATCH'){const me=await requireUser(bearer(event),['DRIVER']);return submitScheduleRequest(parseBody(event),me,decodeURIComponent(p[2]));}
   if(p.length===3&&method==='DELETE'){const me=await requireUser(bearer(event),['DRIVER']);return withdrawScheduleRequest(decodeURIComponent(p[2]),me);}
  }
  if(p[0]!=='admin')return null;
  if(p[1]==='users'&&p.length===4&&p[3]==='demo-password'&&method==='POST'){
   const me=await requireUser(bearer(event),['ADMIN']);
   const issued=await transaction(q=>DemoAccount.issuePassword(q,decodeURIComponent(p[2])));
   await audit('USER',p[2],'CREDENTIALS_REISSUED',{email:issued.email,demoOnly:true,by:me.user_code||me.email});
   return json(200,issued);
  }
  if(p[1]==='driver-schedule'&&p.length===2){
   const me=await requireUser(bearer(event),method==='GET'?['ADMIN','DISPATCHER']:['ADMIN']);
   if(method==='GET')return schedules(event);
   if(method==='POST')return saveSchedule(parseBody(event),me);
   if(method==='PATCH')return toggleSchedule(parseBody(event),me);
  }
  if(p[1]==='driver-schedule-requests'&&p.length===2&&method==='GET'){
   await requireUser(bearer(event),['ADMIN','DISPATCHER']);
   return listScheduleRequests(event);
  }
  if(p[1]==='driver-schedule-requests'&&p.length===4&&p[3]==='decision'&&method==='POST'){
   const me=await requireUser(bearer(event),['ADMIN']);
   return decideScheduleRequest(decodeURIComponent(p[2]),parseBody(event),me);
  }
  if(p[1]==='users'&&method==='GET'&&p.length===2){
   await requireUser(bearer(event),['ADMIN']);
   const r=await query(`SELECT u.*,(SELECT e.active FROM employees e WHERE e.user_id=u.id) AS employee_active,COALESCE((SELECT array_agg(rr.role ORDER BY rr.role) FROM user_role_requests rr WHERE rr.user_id=u.id AND rr.status='APPROVED'),'{}') AS approved_roles,COALESCE((SELECT array_agg(uf.facility_code ORDER BY f.name,uf.facility_code) FROM user_facilities uf JOIN facilities f ON f.facility_code=uf.facility_code WHERE uf.user_id=u.id),'{}') AS linked_facilities FROM users u ORDER BY u.display_name,u.created_at LIMIT 5000`);
   return json(200,{users:r.rows.map(mapUser),functions:FUNCTIONS});
  }
  if(p[1]==='users'&&p.length===3&&method==='PATCH')return updateUser(decodeURIComponent(p[2]),parseBody(event),await requireUser(bearer(event),['ADMIN']));
  return null;
 };
}
module.exports={createUserManager,parseSchedule,operatingClock,FUNCTIONS,ROLES};
