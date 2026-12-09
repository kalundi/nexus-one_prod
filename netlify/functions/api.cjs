const Teams=require('./_shared/teams.cjs');
const Email=require('./_shared/email.cjs');
const crypto=require('crypto');
const NexusFare=require('../../nexus-fare.js');
const NexusRoute=require('../../nexus-route.js');
const RouteFares=require('./_shared/route-fares.cjs');
const ServiceTravelAnalysis=require('./_shared/service-travel-analysis.cjs');
const TripTiming=require('./_shared/trip-timing.cjs');
const NexusTripTiming=require('../../nexus-trip-timing.js');
const TimingAvailability=require('./_shared/timing-availability.cjs');
const {isDuplicateTrip,duplicateTripResponse}=require('./_shared/booking-duplicate.cjs');
const {lookupFlight}=require('./_shared/flightaware.cjs');
const fs=require('fs');
const path=require('path');
const {query,getPool}=require('./_shared/db.cjs');
const {createTrainingHandler}=require('./_shared/training.cjs');
const {json,parseBody,bearer,routePath}=require('./_shared/http.cjs');
const {digest,safeUser,requireUser,audit}=require('./_shared/auth.cjs');
const handleTraining=createTrainingHandler({query,requireUser});
const Maintenance=require('./_shared/maintenance.cjs');
const handleMaintenance=Maintenance.createHandler({monitor:Maintenance.createMonitor({query}),requireUser,bearer,json,parseBody});
const {createUserManager,operatingClock}=require('./_shared/user-manager.cjs');
const handleUserManager=createUserManager({query,getPool,requireUser,audit});
const handleCommunicationTest=require('./_shared/communication-test.cjs').createHandler({requireUser,bearer,parseBody,json,sendEmail,sendTeamsAlert,audit});
const MockAssignments=require('./_shared/mock-trip-assignments.cjs');
const handleMockAssignments=MockAssignments.createHandler({getPool,requireUser,audit,json,parseBody,bearer});
const handleMockPractice=require('./_shared/mock-driver-practice.cjs').createHandler({getPool,requireUser,audit,json,parseBody,bearer});
const {createApplicantResponseHandler}=require('./_shared/applicant-response.cjs');
const handleApplicantResponse=createApplicantResponseHandler({query,sendEmail,audit});
const {buildBrokerBookingPayload,getBrokerAutoBookStatus,resolveBrokerRequestStatus}=require('./_shared/broker-auto-book.cjs');
const {canAdvanceBookingForAvailability}=require('./_shared/dispatch-approval.cjs');
const {buildEmailRecipients,buildSmsRecipients,buildPatientEmailRecipients,buildPatientSmsRecipients,alternateEmailOf}=require('./_shared/notification-routing.cjs');
const PatientNotify=require('./_shared/patient-notifications.cjs');
const {normalizeE164}=require('./_shared/phone.cjs');
const {resolveAssignedStatus}=require('./_shared/assignment-status.cjs');
const {isDriverAssignableStatus, normalizeDriverAcceptanceStatus}=require('./_shared/driver-assignments.cjs');
const {hashPassword, verifyPassword}=require('./_shared/password.cjs');
const {ensureDefaultTestUsers, ensureDefaultUserForEmail}=require('./_shared/default-users.cjs');
const {buildDriverEmployeeLookupSql, buildDriverAvailabilitySql,buildDriverScopeSql}=require('./_shared/employee-driver-lookup.cjs');
const {getFallbackUser, createFallbackSession, getFallbackSession, revokeFallbackSession, getFallbackAssignments, acceptFallbackAssignment, updateFallbackAssignmentStatus}=require('./_shared/fallback-auth.cjs');
const {parseChannels,isDryRunValue,previewSocialSelection,runSocialPublish}=require('./_shared/social-engine.cjs');
const {mapFhirAppointment,parseHl7,verifyIntegrationRequest,payloadDigest,calculateArrivalRisk}=require('./_shared/keymark-connectors.cjs');
const {testConnection:testKeymarkFhirConnection}=require('./_shared/keymark-fhir-client.cjs');
const {bookingPaymentPolicy,requiresFullPaymentBeforeBoarding}=require('./_shared/payment-policy.cjs');
const {resolveBookingFacility}=require('./_shared/booking-facility.cjs');
const {bookingContacts}=require('./_shared/booking-contacts.cjs');
const {getSecureDocument,listSecureDocuments}=require('./_shared/secure-document-registry.cjs');
const {sendSms,getSmsStatus}=require('./_shared/sms-consent.cjs');
const handleSmsTest=require('./_shared/sms-test.cjs').createHandler({requireUser,bearer,parseBody,json,sendSms,getSmsStatus,audit});
const {canPatientSeeDriverLocation,distanceMiles}=require('./_shared/patient-driver-location.cjs');
const LivecareDemo=require('./_shared/livecare-demo.cjs');
const handleFacilityDemo=require('./_shared/facility-demo.cjs').createHandler({query,getPool,requireUser,bearer,json,parseBody,readPlatformSettings});
const DemoAccount=require('./_shared/facility-demo-account.cjs');
const EMS_ROLES=Object.keys(require('../../nexus-ems-roles.js'));
const EMS_ACCESS=require('../../nexus-ems-roles.js').access;
const {requireActiveFacility,facilityCodesForUser}=require('./_shared/facility-access.cjs');
const handleFacilityPortal=require('./_shared/facility-portal.cjs').createHandler({query,requireUser,bearer,json,parseBody});
const {syncBookingCalendar,cancelBookingCalendar}=require('./_shared/booking-calendar.cjs');
const montgomeryOutreachPilot=require('../../data/montgomery-tier-a-outreach-pilot.json');
const STATUS_FLOW={SUBMITTED:'SCHEDULED',REQUESTED:'SCHEDULED',PENDING_APPROVAL:'SCHEDULED',PENDING_DISPATCH_CONFIRMATION:'SCHEDULED',SCHEDULED:'ASSIGNED',ASSIGNED:'EN_ROUTE',EN_ROUTE:'ARRIVED',ARRIVED:'IN_TRANSIT',IN_TRANSIT:'COMPLETED'};
const statusLabel=s=>String(s||'SUBMITTED').toLowerCase().replaceAll('_','-');
const envEnabled=name=>Boolean(process.env[name]);
// Public browser keys, served to visitors via /api/integrations/config. They are kept as
// code constants instead of Netlify env vars to stay under the 4 KB Lambda env limit.
const GOOGLE_MAPS_BROWSER_KEY='AIzaSyBxUsk6C1KUYpf4rRmfnfzA2Pe182D8RVY';
const STRIPE_PUBLISHABLE_KEY='pk_live_51Te4PhP0o9BjdOwSewm2KTex4eFjXpSITUPhTCpBGLznHQKRWSsbhAMUfpoMXmiaHNau68m0CM6EGN3CJBkJ4iUD00ZfvX2mOk';
const clean=v=>String(v??'').trim();
const isTestMode=()=>String(process.env.NEXUS_TEST_MODE||'').toLowerCase()==='true';
let flightLookupRateLimitSchemaPromise=null;
function ensureFlightLookupRateLimitSchema(){
 if(flightLookupRateLimitSchemaPromise)return flightLookupRateLimitSchemaPromise;
 flightLookupRateLimitSchemaPromise=query(`CREATE TABLE IF NOT EXISTS flight_lookup_rate_limits (
  ip_hash text PRIMARY KEY,window_start timestamptz NOT NULL,request_count integer NOT NULL DEFAULT 0
 )`).then(()=>query('ALTER TABLE flight_lookup_rate_limits ENABLE ROW LEVEL SECURITY'))
  .then(()=>query('REVOKE ALL ON TABLE flight_lookup_rate_limits FROM anon, authenticated').catch(()=>{}))
  .catch(error=>{flightLookupRateLimitSchemaPromise=null;throw error});
 return flightLookupRateLimitSchemaPromise;
}
async function claimFlightLookup(event){
 await ensureFlightLookupRateLimitSchema();
 const headers=event.headers||{};
 const clientIp=clean(headers['x-nf-client-connection-ip']||headers['X-Nf-Client-Connection-Ip']||headers['x-forwarded-for']?.split(',')[0]||'unknown');
 const ipHash=crypto.createHmac('sha256',process.env.FLIGHTAWARE_API_KEY||'flight-lookup').update(clientIp).digest('hex');
 const result=await query(`INSERT INTO flight_lookup_rate_limits(ip_hash,window_start,request_count) VALUES($1,now(),1)
  ON CONFLICT(ip_hash) DO UPDATE SET
   window_start=CASE WHEN flight_lookup_rate_limits.window_start<now()-interval '1 minute' THEN now() ELSE flight_lookup_rate_limits.window_start END,
   request_count=CASE WHEN flight_lookup_rate_limits.window_start<now()-interval '1 minute' THEN 1 ELSE flight_lookup_rate_limits.request_count+1 END
  RETURNING request_count`,[ipHash]);
 return Number(result.rows[0]?.request_count||0)<=10;
}
let bookingRateSetSchemaPromise=null;
function ensureBookingRateSetSchema(){
 if(bookingRateSetSchemaPromise)return bookingRateSetSchemaPromise;
 bookingRateSetSchemaPromise=query('ALTER TABLE bookings ADD COLUMN IF NOT EXISTS rate_set text')
  .catch(error=>{bookingRateSetSchemaPromise=null;throw error});
 return bookingRateSetSchemaPromise;
}
let bookingFlightSchemaPromise=null;
function ensureBookingFlightSchema(){
 if(bookingFlightSchemaPromise)return bookingFlightSchemaPromise;
 bookingFlightSchemaPromise=query('ALTER TABLE bookings ADD COLUMN IF NOT EXISTS flight_info jsonb')
  .catch(error=>{bookingFlightSchemaPromise=null;throw error});
 return bookingFlightSchemaPromise;
}
function normalizeBookingFlightInfo(value,tripDate){
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const flightNumber=clean(value.flightNumber).toUpperCase().slice(0,12);
 const terminal=clean(value.terminal).slice(0,80);
 if(!flightNumber&&!terminal)return null;
 const airportStop=clean(value.airportStop).toUpperCase();
 if(!['PICKUP','DESTINATION'].includes(airportStop))throw Object.assign(new Error('Choose whether the airport is the pickup or destination.'),{statusCode:400});
 const date=clean(value.date||tripDate);
 if(date!==clean(tripDate))throw Object.assign(new Error('Flight date must match the ride date.'),{statusCode:400});
 const summary=(item)=>({name:clean(item?.name).slice(0,180),code:clean(item?.code).toUpperCase().slice(0,8)});
 return {
  flightNumber,
  date,
  airportStop,
  movement:airportStop==='PICKUP'?'ARRIVAL':'DEPARTURE',
  airportName:clean(value.airportName).slice(0,240),
  airport:summary(value.airport),
  terminal:terminal||null,
  terminalSource:value.terminalSource==='FLIGHTAWARE'?'FLIGHTAWARE':'MANUAL',
  gate:clean(value.gate).slice(0,40)||null,
  scheduledTime:clean(value.scheduledTime).slice(0,40)||null,
  status:clean(value.status).slice(0,80)||null,
  origin:summary(value.origin),
  destination:summary(value.destination)
 };
}
async function syncCalendarLifecycle(booking){
 if(isTestMode())return {status:'skipped',reason:'test-mode'};
 if(clean(booking?.status).toUpperCase().replaceAll('-','_')==='CANCELLED')return cancelBookingCalendar(booking.reference||booking.id);
 return syncBookingCalendar(booking);
}
let multiRoleSchemaPromise=null;
function ensureMultiRoleSchema(){
 if(multiRoleSchemaPromise)return multiRoleSchemaPromise;
 multiRoleSchemaPromise=(async()=>{
  await query('ALTER TABLE sessions ADD COLUMN IF NOT EXISTS active_role text');
  await query(`CREATE TABLE IF NOT EXISTS user_role_requests (
   id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
   role text NOT NULL CHECK (role IN ('PATIENT','CARETAKER','STAFF','DRIVER','FACILITY','DISPATCHER','BILLING','QA','EXECUTIVE','ADMIN',${EMS_ROLES.map(role=>`'${role}'`).join(',')})),
   status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
   requested_at timestamptz NOT NULL DEFAULT now(),reviewed_at timestamptz,reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL,
   scope_id text,notes text,UNIQUE(user_id,role))`);
  await query('CREATE INDEX IF NOT EXISTS idx_user_role_requests_status ON user_role_requests(status,requested_at DESC)');
  await query('CREATE INDEX IF NOT EXISTS idx_user_role_requests_user ON user_role_requests(user_id,status)');
  await query('ALTER TABLE user_role_requests ENABLE ROW LEVEL SECURITY');
  await query('REVOKE ALL ON TABLE user_role_requests FROM anon, authenticated').catch(()=>{});
 })().catch(error=>{multiRoleSchemaPromise=null;throw error});
 return multiRoleSchemaPromise;
}
let patientPreferencesSchemaPromise=null;
function ensurePatientPreferencesSchema(){
 if(patientPreferencesSchemaPromise)return patientPreferencesSchemaPromise;
 patientPreferencesSchemaPromise=query(`CREATE TABLE IF NOT EXISTS patient_transport_preferences (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mobility_type text NOT NULL DEFAULT 'AMBULATORY' CHECK (mobility_type IN ('AMBULATORY','WHEELCHAIR','BRODA','STRETCHER','BARIATRIC')),
  remains_in_wheelchair boolean NOT NULL DEFAULT false,transfer_assistance boolean NOT NULL DEFAULT false,oxygen_required boolean NOT NULL DEFAULT false,
  preferred_language text,communication_preference text NOT NULL DEFAULT 'SMS' CHECK (communication_preference IN ('SMS','VOICE','EMAIL')),
  default_pickup text,accessibility_notes text,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now())`)
  .then(()=>query('ALTER TABLE patient_transport_preferences ENABLE ROW LEVEL SECURITY'))
  .then(()=>query('REVOKE ALL ON TABLE patient_transport_preferences FROM anon, authenticated').catch(()=>{}))
  .catch(error=>{patientPreferencesSchemaPromise=null;throw error});
 return patientPreferencesSchemaPromise;
}
let careerApplicationsSchemaPromise=null;
function ensureCareerApplicationsSchema(){
 if(careerApplicationsSchemaPromise)return careerApplicationsSchemaPromise;
 careerApplicationsSchemaPromise=query(`CREATE TABLE IF NOT EXISTS career_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),first_name text NOT NULL,last_name text NOT NULL,email text NOT NULL,phone text NOT NULL,
  city text NOT NULL,state text NOT NULL,position text NOT NULL,employment_preference text NOT NULL,available_start_date date,preferred_shift text,
  authorized_to_work boolean NOT NULL DEFAULT false,reliable_transportation boolean NOT NULL DEFAULT false,experience_years text NOT NULL,
  license_state text,certifications text,interest text NOT NULL,additional_information text,resume_name text,resume_mime_type text,resume_data bytea,
  status text NOT NULL DEFAULT 'NEW' CHECK(status IN ('NEW','REVIEWING','INTERVIEW','OFFERED','HIRED','DECLINED','ARCHIVED')),
  internal_notes text,applicant_response text,notification_status jsonb NOT NULL DEFAULT '{}'::jsonb,reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,responded_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now())`)
  .then(()=>query("ALTER TABLE career_applications ADD COLUMN IF NOT EXISTS driveflex_details jsonb NOT NULL DEFAULT '{}'::jsonb"))
  .then(()=>query('CREATE INDEX IF NOT EXISTS idx_career_applications_status_created ON career_applications(status,created_at DESC)'))
  .then(()=>query('ALTER TABLE career_applications ENABLE ROW LEVEL SECURITY'))
  .then(()=>query('REVOKE ALL ON TABLE career_applications FROM anon, authenticated').catch(()=>{}))
  .catch(error=>{careerApplicationsSchemaPromise=null;throw error});
 return careerApplicationsSchemaPromise;
}
const DEMO_SOURCES=new Set(['DEMO','LOCAL','MOCK','TEST']);
const required=(body,fields)=>{for(const f of fields)if(!clean(body[f]))throw Object.assign(new Error(`${f} is required`),{statusCode:400})};
const normalizeBariatricService=value=>{
 const raw=clean(value);const key=raw.toLowerCase().replace(/[_-]+/g,' ');
 return key==='additional capacity'?'bariatric':raw;
};
const secureDocumentSlug=value=>clean(value).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,56)||'document';
async function listUploadedSecureDocuments(){
 const result=await query(`SELECT document_key,title,description,original_name,mime_type,file_size,created_at
   FROM secure_documents WHERE active=true ORDER BY created_at DESC`).catch(error=>{
    if(error?.code==='42P01')return {rows:[]};
    throw error;
   });
 return result.rows.map(row=>({key:row.document_key,title:row.title,description:row.description||'',originalName:row.original_name,mimeType:row.mime_type,fileSize:Number(row.file_size)||0,createdAt:row.created_at,uploaded:true,links:[],calculator:null}));
}
async function listAllSecureDocuments(){return [...listSecureDocuments(),...await listUploadedSecureDocuments()]}
async function findSecureDocument(key){
 const builtIn=getSecureDocument(key);if(builtIn)return {...builtIn,uploaded:false};
 const result=await query(`SELECT document_key,title,description,original_name,mime_type,file_size,created_at
   FROM secure_documents WHERE document_key=$1 AND active=true LIMIT 1`,[clean(key)]).catch(error=>error?.code==='42P01'?{rows:[]}:Promise.reject(error));
 const row=result.rows[0];return row?{key:row.document_key,title:row.title,description:row.description||'',originalName:row.original_name,mimeType:row.mime_type,fileSize:Number(row.file_size)||0,createdAt:row.created_at,uploaded:true,links:[],calculator:null}:null;
}
const reference=()=>`NMT-${new Date().toISOString().slice(0,10).replaceAll('-','')}-${crypto.randomInt(1000,9999)}`;
const TEMP_PASSWORD_ALPHABET='ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';
function generateTempPassword(length=14){
 let out='';
 for(let i=0;i<length;i++)out+=TEMP_PASSWORD_ALPHABET[crypto.randomInt(0,TEMP_PASSWORD_ALPHABET.length)];
 return out;
}
function isDemoReference(value){
 const ref=clean(value).toUpperCase();
 return /^NMT(?:-DRV)?-DEMO-/.test(ref) || ref.includes('-DEMO-');
}
function normalizeBookingSource(value){
 const source=clean(value).toUpperCase()||'CUSTOMER';
 return source==='MOCK'?'MOCK':DEMO_SOURCES.has(source)?'CUSTOMER':source;
}
function tripStartWindowHours(distanceMiles){return Number(distanceMiles)>=30?2:1;}
function normalizeTripDate(value){
 if(value instanceof Date&&!Number.isNaN(value.getTime()))return value.toISOString().slice(0,10);
 const raw=clean(value);
 if(!raw)return '';
 const isoMatch=raw.match(/^(\d{4}-\d{2}-\d{2})/);
 if(isoMatch)return isoMatch[1];
 const parsed=new Date(raw);
 if(!Number.isNaN(parsed.getTime()))return parsed.toISOString().slice(0,10);
 return raw;
}
function normalizeTripTime(value){
 const raw=clean(value||'00:00');
 const hhmm=raw.match(/^(\d{2}:\d{2})/);
 return hhmm?hhmm[1]:raw;
}
function normalizeOptionalTripTime(value){
 const raw=clean(value||'');
 if(!raw) return '';
 const ampm=raw.match(/^(\d{1,2}):(\d{2})\s*(am|pm)$/i);
 if(ampm){
  let h=Number(ampm[1]);
  const m=Number(ampm[2]);
  const meridiem=String(ampm[3]||'').toUpperCase();
  if(!Number.isFinite(h)||!Number.isFinite(m)||h<1||h>12||m<0||m>59) return '';
  if(meridiem==='AM'&&h===12) h=0;
  if(meridiem==='PM'&&h!==12) h+=12;
  return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`;
 }
 const hhmm=raw.match(/^(\d{1,2}):(\d{2})/);
 if(!hhmm) return '';
 const h=Number(hhmm[1]);
 const m=Number(hhmm[2]);
 if(!Number.isFinite(h)||!Number.isFinite(m)||h<0||h>23||m<0||m>59) return '';
 return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`;
}
function extractAppointmentTimeFromNotes(notes){
 const text=clean(notes||'');
 const match=text.match(/(?:Appointment\s*time|Appointment|Appt\s*time|Appt):\s*([0-2]?\d:[0-5]\d(?:\s*(?:AM|PM))?)/i);
 return match?normalizeOptionalTripTime(String(match[1])):'';
}
function appointmentNoteLabel(timeHHMM){
 const normalized=normalizeOptionalTripTime(timeHHMM);
 if(!normalized) return '';
 const [h,m]=normalized.split(':').map(Number);
 const meridiem=h>=12?'PM':'AM';
 const hour12=h%12===0?12:h%12;
 return `${hour12}:${String(m).padStart(2,'0')} ${meridiem}`;
}
function upsertAppointmentNote(notes,appointmentTime){
 const normalized=normalizeOptionalTripTime(appointmentTime);
 if(!normalized) return clean(notes||'')||null;
 const label=appointmentNoteLabel(normalized);
 const base=String(notes||'').replace(/(?:Appointment\s*time|Appointment|Appt\s*time|Appt):\s*[0-2]?\d:[0-5]\d(?:\s*(?:AM|PM))?/ig,'').replace(/\s*\|\s*\|\s*/g,' | ').trim();
 const appointmentLine=`Appointment time: ${label}`;
 if(!base) return appointmentLine;
 if(base.includes('\n')) return `${base}\n${appointmentLine}`;
 return `${base} | ${appointmentLine}`;
}
function extractCheckInTimeFromNotes(notes){
 const text=clean(notes||'');
 const match=text.match(/(?:Check-?in\s*time|Driver\s+yard\s+report\s+time):\s*([0-2]?\d:[0-5]\d(?:\s*(?:AM|PM))?)/i);
 return match?normalizeOptionalTripTime(String(match[1])):'';
}
function upsertCheckInNote(notes,checkInTime){
 const normalized=normalizeOptionalTripTime(checkInTime);
 if(!normalized) return clean(notes||'')||null;
 const label=appointmentNoteLabel(normalized);
 const base=String(notes||'')
  .replace(/(?:Check-?in\s*time|Driver\s+yard\s+report\s+time):\s*[0-2]?\d:[0-5]\d(?:\s*(?:AM|PM))?/ig,'')
  .replace(/\s*\|\s*\|\s*/g,' | ')
  .trim();
 const checkInLine=`Check-in time: ${label}`;
 if(!base) return checkInLine;
 if(base.includes('\n')) return `${base}\n${checkInLine}`;
 return `${base} | ${checkInLine}`;
}
function getSubmittedAppointmentTime(row){
 const explicitAppointment=normalizeOptionalTripTime(row?.appointment_time||row?.appointmentTime||extractAppointmentTimeFromNotes(row?.notes||''));
 if(explicitAppointment) return explicitAppointment;
 const bookingSource=clean(row?.booking_source||row?.bookingSource).toUpperCase();
 if(bookingSource.includes('BROKER')) return normalizeOptionalTripTime(row?.trip_time||row?.time||'');
 return '';
}
function getCheckInTime(row){
 return normalizeOptionalTripTime(row?.check_in_time||row?.checkInTime||extractCheckInTimeFromNotes(row?.notes||''));
}
function formatHistoryValue(value){
 const text=clean(value);
 return text||'—';
}
function collectBookingFieldHistoryEntries(beforeRow,afterRow){
 const before=mapBooking(beforeRow||{});
 const after=mapBooking(afterRow||{});
 const normalizeStatus=value=>String(value||'').trim().toUpperCase().replaceAll('-','_').replaceAll(' ','_');
 const normalizeMoney=value=>{
  if(value===null||value===undefined||clean(value)==='') return '';
  const num=Number(value);
  return Number.isFinite(num)?num.toFixed(2):clean(value);
 };
 const fields=[
  {label:'Status',before:normalizeStatus(before.status),after:normalizeStatus(after.status),displayBefore:before.statusLabel||before.status,displayAfter:after.statusLabel||after.status},
  {label:'Service',before:clean(before.service),after:clean(after.service)},
  {label:'Pickup location type',before:clean(before.pickupLocation||before.pickup_location),after:clean(after.pickupLocation||after.pickup_location)},
  {label:'Pickup',before:clean(before.pickup),after:clean(after.pickup)},
  {label:'Destination location type',before:clean(before.destinationLocation||before.dropoff_location),after:clean(after.destinationLocation||after.dropoff_location)},
  {label:'Destination',before:clean(before.destination),after:clean(after.destination)},
  {label:'Trip date',before:clean(before.date),after:clean(after.date)},
  {label:'Pickup time',before:clean(before.time),after:clean(after.time)},
  {label:'Appointment time',before:clean(before.submittedAppointmentTime),after:clean(after.submittedAppointmentTime)},
  {label:'Check-in time',before:clean(before.checkInTime),after:clean(after.checkInTime)},
  {label:'Driver',before:clean(before.driverName),after:clean(after.driverName)},
  {label:'Vehicle',before:clean(before.vehicleUnit),after:clean(after.vehicleUnit)},
  {label:'Booking source',before:clean(before.bookingSource).toUpperCase(),after:clean(after.bookingSource).toUpperCase()},
  {label:'Submitter login',before:clean(before.submitterEntity),after:clean(after.submitterEntity)},
  {label:'Broker company',before:clean(before.brokerCompanyName),after:clean(after.brokerCompanyName)},
  {label:'Driver confirmed rate',before:normalizeMoney(before.brokerAcceptedRate),after:normalizeMoney(after.brokerAcceptedRate)},
  {label:'Patient name',before:clean(before.name),after:clean(after.name)},
  {label:'Patient phone',before:clean(before.phone),after:clean(after.phone)},
  {label:'Patient email',before:clean(before.email),after:clean(after.email)},
  {label:'Trip notes',before:clean(before.notes),after:clean(after.notes)},
  {label:'Estimated fare',before:normalizeMoney(before.estimatedFare),after:normalizeMoney(after.estimatedFare)}
 ];
 const entries=[];
 for(const field of fields){
  if(field.before===field.after) continue;
  const fromValue=formatHistoryValue(field.displayBefore!=null?field.displayBefore:field.before);
  const toValue=formatHistoryValue(field.displayAfter!=null?field.displayAfter:field.after);
  entries.push(`${field.label} changed: ${fromValue} -> ${toValue}`);
 }
 return entries;
}
function parseTripDateTime(booking){
 const tripDate=normalizeTripDate(booking?.trip_date||booking?.date||'');
 const tripTime=normalizeTripTime(booking?.trip_time||booking?.time||'00:00');
 const parsed=new Date(`${tripDate}T${tripTime.length===5?`${tripTime}:00`:tripTime}`);
 return {tripDate,tripTime,parsed};
}
function getTripStartPolicy(booking,earlyPickupReason=''){
 const {tripDate,tripTime,parsed}=parseTripDateTime(booking);
 const miles=Number(booking?.distance_miles??booking?.distanceMiles);
 const windowHours=tripStartWindowHours(Number.isFinite(miles)?miles:0);
 const windowStart=new Date(parsed.getTime()-windowHours*3600000);
 const reason=clean(earlyPickupReason);
 if(reason){
  return {allowed:true,reason,windowHours,tripDate,tripTime,windowStart};
 }
 if(!tripDate||Number.isNaN(parsed.getTime())){
  return {allowed:true,windowHours,tripDate,tripTime,windowStart};
 }
 const todayIso=new Date().toISOString().slice(0,10);
 if(todayIso!==tripDate){
  return {allowed:false,windowHours,tripDate,tripTime,windowStart,message:`This trip can only start on ${tripDate}. Enter an early pickup reason if the patient requested an earlier pickup.`};
 }
 if(Date.now()>=windowStart.getTime()){
  return {allowed:true,windowHours,tripDate,tripTime,windowStart};
 }
 const readableTime=windowStart.toLocaleString([], { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' });
 return {allowed:false,windowHours,tripDate,tripTime,windowStart,message:`This trip cannot start yet. It unlocks ${windowHours} hour${windowHours===1?'':'s'} before pickup (${readableTime}). Enter an early pickup reason if the patient requested an earlier pickup.`};
}

// Service → preferred vehicle unit prefixes (ordered by preference)
const SERVICE_VEHICLE_PREFS={
 ambulatory:     ['SE-254-01','SUV-254-01','SH-254-01'],
 wheelchair:     ['WV-254-01','SH-254-01'],
 stretcher:      ['ST-254-01'],
 bls:            ['AMB-254-01'],
 als1:           ['AMB-254-02','AMB-254-01'],
 als2:           ['AMB-254-02'],
 facility_transfer:         ['WV-254-01','SH-254-01','SE-254-01','SUV-254-01'],
 facility_transfer_critical:['AMB-254-02','AMB-254-01'],
 bariatric:      ['WV-254-01'],
 broda:          ['WV-254-01','SH-254-01'],
 hospital_discharge:        ['SE-254-01','SUV-254-01','WV-254-01'],
};
// Nex staff mode: role-aware assistant for signed-in users. Role and
// scope come only from the caller's DB session; action execution is
// routed back through this same handler (invokeApi) so the bookings
// PATCH / auto-assign endpoints validate under the caller's own
// session exactly as they do for the trip editor.
const handleStaffAssistant=require('./_shared/staff-assistant.cjs').createHandler({query,requireUser,bearer,json,parseBody,audit,mapBooking,readPlatformSettings,serviceVehiclePrefs:SERVICE_VEHICLE_PREFS,resolveServicePolicyKey,caretakerListTrips:require('./_shared/caretaker-access.cjs').listTrips,invokeApi:async(invokeEvent)=>handler(invokeEvent)});
function fuelPreferenceUnits(booking,settings,prefs){
 const requested=NexusFare.resolveBookingInputs(mapBooking(booking),settings).fuelProfile;
 if(!requested)return prefs;
 return prefs.filter(unit=>{
  const profile=settings.fareRules?.vehicleFuelProfiles?.[unit]||(/^SUV-/.test(unit)?'land_rover':'');
  return profile===requested;
 });
}
async function autoAssign(booking,options={}){
 let reservationClient;
 try{
  const svc=(booking.service||'').toLowerCase().replace(/-/g,'_');
  const settings=await readPlatformSettings();
  const prefs=fuelPreferenceUnits(booking,settings,SERVICE_VEHICLE_PREFS[svc]||SERVICE_VEHICLE_PREFS.ambulatory);
  if(!prefs.length)return {assigned:false,message:'No eligible vehicle matches the selected preference. Dispatch review is required.'};
  reservationClient=await getPool().connect();
  await reservationClient.query('BEGIN');
  await reservationClient.query("SELECT pg_advisory_xact_lock(hashtext('nexus-trip-assignment'))");
  const reservedQuery=(sql,args)=>reservationClient.query(sql,args);
  const availability=await TimingAvailability.resources(mapBooking(booking),settings,reservedQuery,prefs);
  if(availability.reviewReason||!availability.drivers.length||!availability.vehicles.length){await reservationClient.query('ROLLBACK');return {assigned:false,message:availability.reviewReason||'No driver and vehicle cover the full trip, including preparation and handoff.'};}
  const driver=availability.drivers[0],vehicleUnit=availability.vehicles[0].unit_number;
  const driverName=driver.display_name,driverScopeId=driver.scope_id||null,driverEmail=driver.email||null,driverPhone=driver.phone||null;
  const nextStatus=resolveAssignedStatus(booking.status);
  // Update booking
  await reservedQuery(`UPDATE bookings SET driver_name=COALESCE($1,driver_name),driver_scope_id=COALESCE($2,driver_scope_id),vehicle_unit=COALESCE($3,vehicle_unit),status=$5,updated_at=now() WHERE reference=$4`,[driverName,driverScopeId,vehicleUnit,nextStatus,booking.reference]);
  const updatedBookingResult=await reservedQuery('SELECT * FROM bookings WHERE reference=$1',[booking.reference]);
  const updatedBooking=updatedBookingResult.rows[0];
  await reservationClient.query('COMMIT');
  reservationClient.release();reservationClient=null;
  await notifyAssignedDriver(updatedBooking,{driverName,driverScopeId,driverEmail,driverPhone,vehicleUnit}).catch(e=>console.error('[ASSIGNMENT_NOTIFY]',e.message));
  await sendTripStakeholderUpdate(booking,updatedBooking,{display_name:'Nexus Dispatch'},'Driver or vehicle assignment updated',{patientDriverAssigned:options.patientDriverAssigned!==false}).catch(e=>console.error('[TRIP_UPDATE_NOTIFY]',e.message));
  return {assigned:true,driverName,vehicleUnit,status:nextStatus,message:`Assigned to ${driverName||'—'} / ${vehicleUnit||'—'}`};
 }catch(e){if(reservationClient)await reservationClient.query('ROLLBACK').catch(()=>{});console.error('[AUTO-ASSIGN]',e.message);return {assigned:false,message:'Auto-assign error: '+e.message};}
 finally{reservationClient?.release();}
}

async function createBookingFromBrokerRequest(requestBody,requestRow){
 const requestedReference=clean(requestBody?.booking_reference||requestRow?.booking_reference||reference());
 const bookingReference=isDemoReference(requestedReference)?reference():requestedReference;
 const payload=buildBrokerBookingPayload(requestRow||{},requestBody||{},bookingReference);
 payload.booking_source=normalizeBookingSource(payload.booking_source);
 let brokerNotes=upsertAppointmentNote(payload.notes||'',payload.trip_time||'');
 const brokerFareBooking={service:payload.service,date:payload.trip_date,time:payload.pickup_time,appointmentTime:payload.trip_time,createdAt:requestRow?.created_at||new Date().toISOString(),bookingSource:'BROKER',brokerCompanyName:clean(requestBody?.broker_name||requestRow?.broker_name||'')||null,submitterEntity:clean(requestBody?.submitted_by||requestRow?.submitted_by||'')||null,tripType:payload.trip_type,returnTripDate:payload.return_trip_date,returnTripTime:payload.return_trip_time,distanceMiles:requestBody.distance_miles||requestRow?.parsed_payload?.distance_miles||0,intakePayload:{...(requestRow?.parsed_payload||{}),...requestBody}};
 const fare=NexusFare.calculateEstimate(brokerFareBooking,await readPlatformSettings());
 brokerNotes+=' | Fare inputs: '+JSON.stringify(fare.inputs);
 await ensureBookingRateSetSchema();
 const bookingResult=await query(`INSERT INTO bookings(reference,name,phone,email,service,pickup,destination,trip_date,trip_time,status,notes,pickup_lat,pickup_lng,destination_lat,destination_lng,distance_miles,estimated_duration,estimated_fare,booking_source,submitter_entity,broker_company_name,broker_accepted_rate,created_at,updated_at,trip_type,return_trip_date,return_trip_time,pickup_time,rate_set)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'SUBMITTED',$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,now(),now(),$22,$23,$24,$25,$26) RETURNING *`,[payload.reference,payload.name,payload.phone,payload.email,payload.service,payload.pickup,payload.destination,payload.trip_date,payload.pickup_time||payload.trip_time,brokerNotes,payload.pickup_lat,payload.pickup_lng,payload.destination_lat,payload.destination_lng,fare.inputs.miles,null,fare.discountedTotal,payload.booking_source,clean(requestBody?.submitted_by||requestRow?.submitted_by||payload.email||'')||null,clean(requestBody?.broker_name||requestRow?.broker_name||'')||null,null,payload.trip_type,payload.return_trip_date,payload.return_trip_time,payload.pickup_time?`${payload.trip_date} ${payload.pickup_time}`:null,NexusFare.resolveRateSet(brokerFareBooking)==='gov'?'gov':null]);
 const booking=bookingResult.rows[0];
 const teamsNotification=await sendBookingTeamsAlert(booking,'🚐 New Broker Trip Booked — Admin_NMT','New Broker Trip Booked');
 await query('UPDATE bookings SET notification_status=$2::jsonb WHERE reference=$1',[booking.reference,JSON.stringify({teams:teamsNotification})]).catch(()=>{});
 await query('INSERT INTO trip_status_history(booking_reference,status,status_label,note,actor) VALUES($1,$2,$3,$4,$5)',[booking.reference,'SUBMITTED','submitted','Broker request materialized into a booking','DISPATCH']);
 const autoAssignResult=await autoAssign(booking);
 const calendarSync=await syncCalendarLifecycle(booking);
 const requestStatus=resolveBrokerRequestStatus({bookingCreated:true,autoAssigned:autoAssignResult.assigned});
 await query('UPDATE broker_requests SET booking_reference=$2,request_status=$3,updated_at=now() WHERE id=$1',[requestRow.id,booking.reference,requestStatus]);
 return {booking,requestStatus,autoAssignResult,calendarSync};
}

const DEFAULT_PRICING={
 wheelchair:{label:'Wheelchair Transportation',base:98,includedMiles:8,perMile:4.1,waitPer15:18.75},
 ambulatory:{label:'Ambulatory Transportation',base:75,includedMiles:5,perMile:3.55,waitPer15:12.5},
 facility_transfer:{label:'Facility-to-Facility Transfer (Routine IFT)',base:165,includedMiles:8,perMile:5.25,waitPer15:30},
 facility_transfer_critical:{label:'Facility-to-Facility Transfer (High-Acuity IFT)',base:340,includedMiles:8,perMile:8.75,waitPer15:45},
 broda:{label:'Broda Chair Transportation',base:165,includedMiles:8,perMile:5.5,waitPer15:25},
 stretcher:{label:'Stretcher Transportation',base:455,includedMiles:8,perMile:7.95,waitPer15:36.25},
 bariatric:{label:'Bariatric Transportation',base:430,includedMiles:8,perMile:9.95,waitPer15:45},
 bls:{label:'BLS Ambulance',base:1125,includedMiles:0,perMile:18.5,waitPer15:50},
 als1:{label:'ALS I Ambulance',base:1395,includedMiles:0,perMile:21.5,waitPer15:62.5},
 als2:{label:'ALS II Ambulance',base:1450,includedMiles:0,perMile:24.5,waitPer15:75}
};

// Competitive (government / institutional bid) rate card — owner-approved
// Dec 2, 2026. Applies to institutional payers only (DORS/government,
// nursing homes, rehabs, hospitals, facilities); individuals stay on
// DEFAULT_PRICING. Only the four bid services differ from standard; every
// other service mirrors the standard defaults. Bariatric is its own
// service key in this schema, so its competitive base ($350) is stored
// directly on the bariatric row. Wait is stored per 15 minutes:
// $50/hr = $12.50, $75/hr = $18.75.
const DEFAULT_PRICING_GOV={
 wheelchair:{label:'Wheelchair Transportation',base:75,includedMiles:5,perMile:3.25,waitPer15:12.5},
 ambulatory:{label:'Ambulatory Transportation',base:55,includedMiles:5,perMile:3,waitPer15:12.5},
 facility_transfer:{label:'Facility-to-Facility Transfer (Routine IFT)',base:165,includedMiles:8,perMile:5.25,waitPer15:35},
 facility_transfer_critical:{label:'Facility-to-Facility Transfer (High-Acuity IFT)',base:340,includedMiles:8,perMile:8.75,waitPer15:50},
 broda:{label:'Broda Chair Transportation',base:165,includedMiles:8,perMile:5.5,waitPer15:18},
 stretcher:{label:'Stretcher Transportation',base:345,includedMiles:5,perMile:4,waitPer15:18.75},
 bariatric:{label:'Bariatric Transportation',base:350,includedMiles:5,perMile:4,waitPer15:18.75},
 bls:{label:'BLS Ambulance',base:1125,includedMiles:0,perMile:18.5,waitPer15:35},
 als1:{label:'ALS I Ambulance',base:1395,includedMiles:0,perMile:21.5,waitPer15:40},
 als2:{label:'ALS II Ambulance',base:1450,includedMiles:0,perMile:24.5,waitPer15:45}
};

const DEFAULT_SERVICE_POLICIES={
 wheelchair:{cancellationFee:40,noShowFee:60,trafficOverageFeePerHour:25,returnMilesInclusionPct:100,afterHoursSurchargePct:30,weekendSurchargePct:30,holidaySurchargePct:30},
 ambulatory:{cancellationFee:35,noShowFee:50,trafficOverageFeePerHour:20,returnMilesInclusionPct:100,afterHoursSurchargePct:30,weekendSurchargePct:30,holidaySurchargePct:30},
 facility_transfer:{cancellationFee:85,noShowFee:115,trafficOverageFeePerHour:42,returnMilesInclusionPct:100,afterHoursSurchargePct:30,weekendSurchargePct:30,holidaySurchargePct:30},
 facility_transfer_critical:{cancellationFee:180,noShowFee:240,trafficOverageFeePerHour:75,returnMilesInclusionPct:100,afterHoursSurchargePct:30,weekendSurchargePct:30,holidaySurchargePct:30},
 broda:{cancellationFee:75,noShowFee:95,trafficOverageFeePerHour:35,returnMilesInclusionPct:100,afterHoursSurchargePct:30,weekendSurchargePct:30,holidaySurchargePct:30},
 stretcher:{cancellationFee:120,noShowFee:150,trafficOverageFeePerHour:50,returnMilesInclusionPct:100,afterHoursSurchargePct:30,weekendSurchargePct:30,holidaySurchargePct:30},
 bariatric:{cancellationFee:160,noShowFee:200,trafficOverageFeePerHour:65,returnMilesInclusionPct:100,afterHoursSurchargePct:30,weekendSurchargePct:30,holidaySurchargePct:30},
 bls:{cancellationFee:200,noShowFee:260,trafficOverageFeePerHour:85,returnMilesInclusionPct:100,afterHoursSurchargePct:30,weekendSurchargePct:30,holidaySurchargePct:30},
 als1:{cancellationFee:250,noShowFee:325,trafficOverageFeePerHour:95,returnMilesInclusionPct:100,afterHoursSurchargePct:30,weekendSurchargePct:30,holidaySurchargePct:30},
 als2:{cancellationFee:300,noShowFee:390,trafficOverageFeePerHour:110,returnMilesInclusionPct:100,afterHoursSurchargePct:30,weekendSurchargePct:30,holidaySurchargePct:30}
};

const DEFAULT_PLATFORM_SETTINGS={
 pricing:DEFAULT_PRICING,
 pricingGov:DEFAULT_PRICING_GOV,
 fareRules:{
  minimumFare:0,
  fuelSurchargePerMile:0,
  vehicleFuelRatesPerMile:Object.fromEntries(Object.entries(NexusFare.fuelProfiles).map(([key,profile])=>[key,profile.rate])),
  ambulatoryFuelProfile:'land_rover',
  vehicleFuelProfiles:{},
  fuelPricingMode:'MANUAL',
  fuelIndexSource:'EIA',
  fuelIndexSeriesId:'PET.EMM_EPM0_PTE_SUS_DPG.W',
  fuelIndexPricePerGallon:0,
  fuelBaselinePricePerGallon:3.25,
  fuelEfficiencyMpg:10,
  fuelOperationalBufferPct:20,
  tollCostPerTrip:0,
  maintenanceCostPerMile:0,
  insuranceCostPerTrip:0,
  dispatchOverheadPerTrip:0,
  cleaningCostPerTrip:0,
  complianceCostPerTrip:0,
  otherVariableCostPerTrip:0,
  fuelLastUpdatedAt:null,
 afterHoursSurchargePct:30,
 weekendSurchargePct:30,
 holidaySurchargePct:30,
  cancellationFee:30,
  cancellationWindowHours:24,
  cancellationLeadHours:72,
  noShowFee:50,
  freeWaitMinutes:15,
  waitingPolicyVersion:2,
  serviceTravelPolicyVersion:4,
  serviceSpeedModel:'CRUISING_CEILING',cruisingReferenceSpeedMph:65,
  smartTiming:{enabled:true,checkInLeadMinutes:15,reliabilityBufferMinutes:5,minimumHistorySamples:10,historyPercentile:85},
  deadheadRatePct:50,
  shortNoticeHours:24,
  shortNoticeSurchargePct:30,
  cardProcessingFeePct:3,
  mileageRoundingRule:'TENTH_MILE',
  telemetryRefreshSeconds:20,
  maxBookingDistanceMiles:125,
  returnMilesThreshold:10,
  returnMilesInclusionPct:100,
  trafficOverageFeePerHour:0,
  trafficOverageGraceMinutes:0,
  servicePolicies:DEFAULT_SERVICE_POLICIES
 },
 organization:{
  name:'Nexus Medical Transit',
  phone:'(888) 760-4990',
  email:'contact@nexusmt.com',
  website:'https://nexusmt.com',
  yardAddress:'22505 Gateway Center Dr, Clarksburg MD 20871',
  preTripInspectionMinutes:45
 },
 activeServices:['AMBULANCE','WHEELCHAIR','STRETCHER','HOSPITAL_DISCHARGE','FACILITY_TRANSFER','FACILITY_TRANSFER_CRITICAL']
};

// Competitive fare rules: derived from the standard fare rules so every
// operational setting (speed model, smart timing, booking limits) follows
// the standard configuration, while every charge the competitive card
// promises to drop is zeroed — no deadhead charge, no fuel surcharge, no
// after-hours / weekend / holiday / short-notice percentage premiums, no
// card processing fee, no traffic overage fee, and no free wait minutes
// (competitive wait time bills from the first minute at waitPer15).
function govServicePoliciesFrom(stdPolicies){
 const src=stdPolicies&&typeof stdPolicies==='object'?stdPolicies:DEFAULT_SERVICE_POLICIES;
 return Object.fromEntries(Object.entries(src).map(([key,policy])=>[key,{...policy,freeWaitMinutes:0,afterHoursSurchargePct:0,weekendSurchargePct:0,holidaySurchargePct:0,trafficOverageFeePerHour:0}]));
}
function defaultGovFareRules(stdFareRules){
 const std=stdFareRules&&typeof stdFareRules==='object'?stdFareRules:DEFAULT_PLATFORM_SETTINGS.fareRules;
 return {...std,
  minimumFare:0,
  fuelSurchargePerMile:0,
  vehicleFuelRatesPerMile:Object.fromEntries(Object.keys(std.vehicleFuelRatesPerMile||{}).map(key=>[key,0])),
  afterHoursSurchargePct:0,
  weekendSurchargePct:0,
  holidaySurchargePct:0,
  freeWaitMinutes:0,
  waitingPolicyVersion:2,
  deadheadRatePct:0,
  shortNoticeSurchargePct:0,
  cardProcessingFeePct:0,
  trafficOverageFeePerHour:0,
  servicePolicies:govServicePoliciesFrom(std.servicePolicies)
 };
}
DEFAULT_PLATFORM_SETTINGS.fareRulesGov=defaultGovFareRules(DEFAULT_PLATFORM_SETTINGS.fareRules);

async function ensureSettingsTable(){
 await query(`CREATE TABLE IF NOT EXISTS system_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
 )`);
}

const n=(v,d=0)=>{const x=Number(v);return Number.isFinite(x)?x:d};
const clamp=(v,min,max)=>Math.min(max,Math.max(min,v));
const PAYMENT_COMPLETE_STATUSES=new Set(['DEPOSIT_PAID','PAID_IN_FULL']);

function toIsoDate(value){
 const raw=clean(value);
 if(!raw)return '';
 const match=raw.match(/^(\d{4}-\d{2}-\d{2})$/);
 if(match)return match[1];
 const parsed=new Date(raw);
 return Number.isNaN(parsed.getTime())?'':parsed.toISOString().slice(0,10);
}

function startOfMonth(date=new Date()){
 return new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),1)).toISOString().slice(0,10);
}

function endOfMonth(date=new Date()){
 return new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).toISOString().slice(0,10);
}

function parseAnalyticsRange(event){
 const qs=event.queryStringParameters||{};
 const today=new Date();
 const start=toIsoDate(qs.start)||startOfMonth(today);
 const end=toIsoDate(qs.end)||endOfMonth(today);
 const groupBy=['day','week','month'].includes(clean(qs.groupBy).toLowerCase())?clean(qs.groupBy).toLowerCase():'day';
 return {start,end,groupBy};
}

function analyticsBucketSql(groupBy){
 if(groupBy==='month')return `to_char(date_trunc('month', trip_date::timestamp), 'YYYY-MM')`;
 if(groupBy==='week')return `to_char(date_trunc('week', trip_date::timestamp), 'YYYY-MM-DD')`;
 return `to_char(trip_date::date, 'YYYY-MM-DD')`;
}

async function getRevenueAnalytics(start,end,groupBy){
 const seriesBucket=analyticsBucketSql(groupBy);
 const summaryResult=await query(`
  SELECT
   COUNT(*)::int AS bookings,
   COALESCE(SUM(COALESCE(estimated_fare,0)),0)::numeric(12,2) AS estimated_revenue,
   COALESCE(SUM(CASE WHEN payment_status='PAID_IN_FULL' THEN COALESCE(estimated_fare,0) WHEN payment_status='DEPOSIT_PAID' THEN COALESCE(deposit_amount,0) ELSE 0 END),0)::numeric(12,2) AS cash_collected,
   COALESCE(SUM(COALESCE(balance_due,0)),0)::numeric(12,2) AS outstanding_balance,
   COALESCE(SUM(COALESCE(deposit_amount,0)),0)::numeric(12,2) AS deposits_captured,
   COALESCE(SUM(CASE WHEN cancellation_fee_applied THEN COALESCE(cancellation_fee_amount,0) ELSE 0 END),0)::numeric(12,2) AS cancellation_fees,
   COUNT(*) FILTER (WHERE status='COMPLETED')::int AS completed_trips,
   COUNT(*) FILTER (WHERE payment_status='PAID_IN_FULL')::int AS paid_in_full_trips,
   COUNT(*) FILTER (WHERE payment_status='DEPOSIT_PAID')::int AS deposit_trips
  FROM bookings
  WHERE trip_date >= $1 AND trip_date <= $2
 `,[start,end]);
 const summary=summaryResult.rows[0]||{};

 const seriesResult=await query(`
  SELECT
   ${seriesBucket} AS bucket,
   COUNT(*)::int AS bookings,
   COALESCE(SUM(COALESCE(estimated_fare,0)),0)::numeric(12,2) AS estimated_revenue,
   COALESCE(SUM(CASE WHEN payment_status='PAID_IN_FULL' THEN COALESCE(estimated_fare,0) WHEN payment_status='DEPOSIT_PAID' THEN COALESCE(deposit_amount,0) ELSE 0 END),0)::numeric(12,2) AS cash_collected,
   COUNT(*) FILTER (WHERE status='COMPLETED')::int AS completed_trips
  FROM bookings
  WHERE trip_date >= $1 AND trip_date <= $2
  GROUP BY 1
  ORDER BY 1
 `,[start,end]);

 const serviceResult=await query(`
  SELECT
   COALESCE(NULLIF(service,''),'unknown') AS service,
   COUNT(*)::int AS bookings,
   COALESCE(SUM(COALESCE(estimated_fare,0)),0)::numeric(12,2) AS estimated_revenue,
   COALESCE(AVG(NULLIF(estimated_fare,0)),0)::numeric(12,2) AS average_fare
  FROM bookings
  WHERE trip_date >= $1 AND trip_date <= $2
  GROUP BY 1
  ORDER BY estimated_revenue DESC, bookings DESC
 `,[start,end]);

 const statusResult=await query(`
  SELECT
   COALESCE(NULLIF(status,''),'UNKNOWN') AS status,
   COUNT(*)::int AS bookings,
   COALESCE(SUM(COALESCE(estimated_fare,0)),0)::numeric(12,2) AS estimated_revenue
  FROM bookings
  WHERE trip_date >= $1 AND trip_date <= $2
  GROUP BY 1
  ORDER BY bookings DESC
 `,[start,end]);

 const paymentStatusResult=await query(`
  SELECT
   COALESCE(NULLIF(payment_status,''),'UNPAID') AS payment_status,
   COUNT(*)::int AS bookings,
   COALESCE(SUM(COALESCE(estimated_fare,0)),0)::numeric(12,2) AS estimated_revenue,
   COALESCE(SUM(COALESCE(balance_due,0)),0)::numeric(12,2) AS outstanding_balance
  FROM bookings
  WHERE trip_date >= $1 AND trip_date <= $2
  GROUP BY 1
  ORDER BY bookings DESC
 `,[start,end]);

 const sourceResult=await query(`
  SELECT
   COALESCE(NULLIF(booking_source,''),'CUSTOMER') AS booking_source,
   COUNT(*)::int AS bookings,
   COALESCE(SUM(COALESCE(estimated_fare,0)),0)::numeric(12,2) AS estimated_revenue
  FROM bookings
  WHERE trip_date >= $1 AND trip_date <= $2
  GROUP BY 1
  ORDER BY estimated_revenue DESC, bookings DESC
 `,[start,end]);

 const rangeStart=new Date(`${start}T00:00:00Z`);
 const rangeEnd=new Date(`${end}T00:00:00Z`);
 const daySpan=Math.max(1,Math.round((rangeEnd-rangeStart)/86400000)+1);
 const today=new Date();
 const periodIsCurrentMonth=start===startOfMonth(today)&&end===endOfMonth(today);
 const elapsedDays=periodIsCurrentMonth?Math.max(1,today.getUTCDate()):daySpan;
 const estimatedRevenue=n(summary.estimated_revenue);
 const projectedMonthRevenue=periodIsCurrentMonth?Number(((estimatedRevenue/elapsedDays)*new Date(Date.UTC(today.getUTCFullYear(),today.getUTCMonth()+1,0)).getUTCDate()).toFixed(2)):estimatedRevenue;
 const completedTrips=n(summary.completed_trips);
 const bookings=n(summary.bookings);

 return {
  period:{start,end,groupBy,days:daySpan,isCurrentMonth:periodIsCurrentMonth},
  summary:{
   bookings,
   completedTrips,
   completionRate:bookings?Number(((completedTrips/bookings)*100).toFixed(2)):0,
   estimatedRevenue:Number(estimatedRevenue.toFixed(2)),
   cashCollected:Number(n(summary.cash_collected).toFixed(2)),
   outstandingBalance:Number(n(summary.outstanding_balance).toFixed(2)),
   depositsCaptured:Number(n(summary.deposits_captured).toFixed(2)),
   cancellationFees:Number(n(summary.cancellation_fees).toFixed(2)),
   averageTicket:bookings?Number((estimatedRevenue/bookings).toFixed(2)):0,
   projectedPeriodRevenue:projectedMonthRevenue,
   paidInFullTrips:n(summary.paid_in_full_trips),
   depositTrips:n(summary.deposit_trips)
  },
  series:seriesResult.rows.map((row)=>(
   {bucket:row.bucket,bookings:Number(row.bookings||0),estimatedRevenue:Number(row.estimated_revenue||0),cashCollected:Number(row.cash_collected||0),completedTrips:Number(row.completed_trips||0)}
  )),
  breakdowns:{
   byService:serviceResult.rows.map((row)=>({service:row.service,bookings:Number(row.bookings||0),estimatedRevenue:Number(row.estimated_revenue||0),averageFare:Number(row.average_fare||0)})),
   byStatus:statusResult.rows.map((row)=>({status:statusLabel(row.status),bookings:Number(row.bookings||0),estimatedRevenue:Number(row.estimated_revenue||0)})),
   byPaymentStatus:paymentStatusResult.rows.map((row)=>({paymentStatus:row.payment_status,bookings:Number(row.bookings||0),estimatedRevenue:Number(row.estimated_revenue||0),outstandingBalance:Number(row.outstanding_balance||0)})),
   bySource:sourceResult.rows.map((row)=>({bookingSource:row.booking_source,bookings:Number(row.bookings||0),estimatedRevenue:Number(row.estimated_revenue||0)}))
  },
  governance:{
   piiIncluded:false,
   intendedRoles:['ADMIN','EXECUTIVE','BILLING'],
   sourceTables:['bookings','trip_status_history','audit_log']
  }
 };
}

  const DRIVER_PAY_RATES={ambulatory:20,wheelchair:25,stretcher:30,ambulance:40};

  function resolveCostBand(service){
   const raw=String(service||'').trim().toLowerCase();
   if(!raw)return 'ambulatory';
   if(raw.includes('wheel')||raw.includes('broda'))return 'wheelchair';
   if(raw.includes('stretcher')||raw.includes('bariatric'))return 'stretcher';
   if(raw.includes('ambulance')||raw.includes('bls')||raw.includes('als')||raw.includes('critical')||raw.includes('cct'))return 'ambulance';
   if(raw.includes('facility_transfer_critical'))return 'ambulance';
   return 'ambulatory';
  }

  function parseCostAnalyzerRange(event){
   const qs=event.queryStringParameters||{};
   const {start,end,groupBy}=parseAnalyticsRange(event);
   const limit=Math.min(5000,Math.max(50,Number(qs.limit||500)||500));
   return {
    start,
    end,
    groupBy,
    limit,
    driver:clean(qs.driver),
    vehicle:clean(qs.vehicle),
    service:clean(qs.service),
    source:clean(qs.source).toUpperCase(),
    status:clean(qs.status).toUpperCase(),
    includeCancelled:String(qs.includeCancelled||'false').toLowerCase()==='true'
   };
  }

  function costBucketLabel(dateValue,groupBy){
   const dateText=String(dateValue||'').slice(0,10);
   if(!/^\d{4}-\d{2}-\d{2}$/.test(dateText))return dateText||'unknown';
   if(groupBy==='day')return dateText;
   const dt=new Date(`${dateText}T00:00:00Z`);
   if(Number.isNaN(dt.getTime()))return dateText;
   if(groupBy==='month')return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth()+1).padStart(2,'0')}`;
   const day=dt.getUTCDay()||7;
   dt.setUTCDate(dt.getUTCDate()-(day-1));
   return dt.toISOString().slice(0,10);
  }

  function sumCostBucket(map,key,cost,revenue,profit,trips){
   if(!map[key])map[key]={bucket:key,trips:0,totalCost:0,totalRevenue:0,totalProfit:0};
   map[key].trips+=trips;
   map[key].totalCost+=cost;
   map[key].totalRevenue+=revenue;
   map[key].totalProfit+=profit;
  }

  function rankBreakdown(map,labelKey){
   return Object.values(map).sort((a,b)=>b.totalCost-a.totalCost||b.trips-a.trips).map((item)=>({
    [labelKey]:item[labelKey],
    trips:item.trips,
    totalCost:Number(item.totalCost.toFixed(2)),
    totalRevenue:Number(item.totalRevenue.toFixed(2)),
    totalProfit:Number(item.totalProfit.toFixed(2)),
    averageCostPerTrip:item.trips?Number((item.totalCost/item.trips).toFixed(2)):0
   }));
  }

  function toCostAnalyzerCsv(rows){
    const header=['reference','trip_date','trip_time','service','driver_name','vehicle_unit','distance_miles','estimated_fare','cost_band','driver_pay','fuel_price_per_gallon','mpg_used','fuel_cost','toll_cost','maintenance_cost','insurance_cost','dispatch_overhead_cost','cleaning_cost','compliance_cost','other_variable_cost','other_cost_total','trip_cost','profit'];
   const escape=(value)=>{const str=String(value??'');return /[",\n]/.test(str)?`"${str.replaceAll('"','""')}"`:str;};
   return [header.join(','),...rows.map((row)=>header.map((key)=>escape(row[key])).join(','))].join('\n');
  }

    function sortTextOptions(values=[]){
    return Array.from(new Set(values.map((value)=>clean(value)).filter(Boolean))).sort((a,b)=>a.localeCompare(b));
    }

    async function getCostAnalyzerFilterOptions(options){
    const where=['trip_date >= $1','trip_date <= $2'];
    const params=[options.start,options.end];
    if(!options.includeCancelled)where.push(`COALESCE(status,'') <> 'CANCELLED'`);
    const sqlWhere=where.join(' AND ');
    const [drivers,vehicles,services,sources,statuses]=await Promise.all([
     query(`SELECT DISTINCT COALESCE(NULLIF(trim(driver_name),''),'Unassigned') AS value FROM bookings WHERE ${sqlWhere} ORDER BY 1`,params),
     query(`SELECT DISTINCT COALESCE(NULLIF(trim(vehicle_unit),''),'Unassigned') AS value FROM bookings WHERE ${sqlWhere} ORDER BY 1`,params),
     query(`SELECT DISTINCT COALESCE(NULLIF(trim(service),''),'unknown') AS value FROM bookings WHERE ${sqlWhere} ORDER BY 1`,params),
     query(`SELECT DISTINCT COALESCE(NULLIF(trim(booking_source),''),'CUSTOMER') AS value FROM bookings WHERE ${sqlWhere} ORDER BY 1`,params),
     query(`SELECT DISTINCT COALESCE(NULLIF(trim(status),''),'SUBMITTED') AS value FROM bookings WHERE ${sqlWhere} ORDER BY 1`,params)
    ]);
    return {
     drivers:sortTextOptions((drivers.rows||[]).map((row)=>row.value)),
     vehicles:sortTextOptions((vehicles.rows||[]).map((row)=>row.value)),
     services:sortTextOptions((services.rows||[]).map((row)=>row.value)),
     sources:sortTextOptions((sources.rows||[]).map((row)=>String(row.value||'').toUpperCase())),
     statuses:sortTextOptions((statuses.rows||[]).map((row)=>String(row.value||'').toUpperCase()))
    };
    }

  async function getCostAnalyzerAnalytics(options){
   const settings=await readPlatformSettings();
   const fareRules=settings.fareRules||{};
   const fuelIndexPrice=n(fareRules.fuelIndexPricePerGallon,0);
   const fuelPricePerGallon=fuelIndexPrice>0?fuelIndexPrice:n(fareRules.fuelBaselinePricePerGallon,3.25);
   const defaultMpg=clamp(n(fareRules.fuelEfficiencyMpg,10),1,100);
   const fuelBufferPct=clamp(n(fareRules.fuelOperationalBufferPct,0),0,300);
    const tollCostPerTrip=clamp(n(fareRules.tollCostPerTrip,0),0,1000);
    const maintenanceCostPerMile=clamp(n(fareRules.maintenanceCostPerMile,0),0,100);
    const insuranceCostPerTrip=clamp(n(fareRules.insuranceCostPerTrip,0),0,1000);
    const dispatchOverheadPerTrip=clamp(n(fareRules.dispatchOverheadPerTrip,0),0,1000);
    const cleaningCostPerTrip=clamp(n(fareRules.cleaningCostPerTrip,0),0,1000);
    const complianceCostPerTrip=clamp(n(fareRules.complianceCostPerTrip,0),0,1000);
    const otherVariableCostPerTrip=clamp(n(fareRules.otherVariableCostPerTrip,0),0,1000);

   const where=['b.trip_date >= $1','b.trip_date <= $2'];
   const params=[options.start,options.end];
   let idx=3;
   if(options.driver){where.push(`COALESCE(b.driver_name,'') ILIKE $${idx++}`);params.push(`%${options.driver}%`);}
   if(options.vehicle){where.push(`COALESCE(b.vehicle_unit,'') ILIKE $${idx++}`);params.push(`%${options.vehicle}%`);}
   if(options.service){where.push(`COALESCE(b.service,'') ILIKE $${idx++}`);params.push(`%${options.service}%`);}
   if(options.source){where.push(`COALESCE(b.booking_source,'CUSTOMER') = $${idx++}`);params.push(options.source);}
   if(options.status){where.push(`COALESCE(b.status,'SUBMITTED') = $${idx++}`);params.push(options.status);}
   if(!options.includeCancelled){where.push(`COALESCE(b.status,'') <> 'CANCELLED'`);}
   params.push(options.limit);

   const bookings=await query(`
    SELECT
     b.reference,b.trip_date,b.trip_time,b.service,b.status,b.booking_source,
     b.driver_name,b.vehicle_unit,
     COALESCE(b.distance_miles,0)::numeric(12,2) AS distance_miles,
     COALESCE(b.estimated_fare,0)::numeric(12,2) AS estimated_fare,
     v.vehicle_type,
     v.fuel_efficiency_mpg,
     COALESCE(NULLIF(v.metadata->>'mpg_rating',''),'0')::numeric(12,2) AS vehicle_metadata_mpg
    FROM bookings b
    LEFT JOIN vehicles v ON v.unit_number=b.vehicle_unit
    WHERE ${where.join(' AND ')}
    ORDER BY b.trip_date DESC,b.trip_time DESC,b.reference DESC
    LIMIT $${idx}
   `,params);

   const seriesMap={};
   const byDriver={};
   const byVehicle={};
   const byService={};
   const bySource={};
   const byStatus={};
   const tripRows=[];

  let totalTrips=0;let totalRevenue=0;let totalCost=0;let totalDriverPay=0;let totalFuelCost=0;
  let totalTollCost=0;let totalMaintenanceCost=0;let totalInsuranceCost=0;let totalDispatchOverheadCost=0;let totalCleaningCost=0;let totalComplianceCost=0;let totalOtherVariableCost=0;

   for(const row of bookings.rows||[]){
    const distance=n(row.distance_miles,0);
    const estimatedFare=n(row.estimated_fare,0);
    const band=resolveCostBand(row.service);
    const driverPay=n(DRIVER_PAY_RATES[band],20);
    const mpgCandidate=n(row.fuel_efficiency_mpg,0)>0?n(row.fuel_efficiency_mpg,0):n(row.vehicle_metadata_mpg,0);
    const mpgUsed=mpgCandidate>0?mpgCandidate:defaultMpg;
    const gallonsUsed=distance>0?distance/mpgUsed:0;
    const fuelCostRaw=gallonsUsed*fuelPricePerGallon;
    const fuelCost=fuelCostRaw*(1+(fuelBufferPct/100));
    const tollCost=tollCostPerTrip;
    const maintenanceCost=distance*maintenanceCostPerMile;
    const insuranceCost=insuranceCostPerTrip;
    const dispatchOverheadCost=dispatchOverheadPerTrip;
    const cleaningCost=cleaningCostPerTrip;
    const complianceCost=complianceCostPerTrip;
    const otherVariableCost=otherVariableCostPerTrip;
    const otherCostTotal=tollCost+maintenanceCost+insuranceCost+dispatchOverheadCost+cleaningCost+complianceCost+otherVariableCost;
    const tripCost=driverPay+fuelCost+otherCostTotal;
    const profit=estimatedFare-tripCost;
    const bucket=costBucketLabel(row.trip_date,options.groupBy);

    totalTrips+=1;
    totalRevenue+=estimatedFare;
    totalCost+=tripCost;
    totalDriverPay+=driverPay;
    totalFuelCost+=fuelCost;
    totalTollCost+=tollCost;
    totalMaintenanceCost+=maintenanceCost;
    totalInsuranceCost+=insuranceCost;
    totalDispatchOverheadCost+=dispatchOverheadCost;
    totalCleaningCost+=cleaningCost;
    totalComplianceCost+=complianceCost;
    totalOtherVariableCost+=otherVariableCost;

    sumCostBucket(seriesMap,bucket,tripCost,estimatedFare,profit,1);

    const driverKey=clean(row.driver_name)||'Unassigned';
    if(!byDriver[driverKey])byDriver[driverKey]={driver:driverKey,trips:0,totalCost:0,totalRevenue:0,totalProfit:0};
    byDriver[driverKey].trips+=1;byDriver[driverKey].totalCost+=tripCost;byDriver[driverKey].totalRevenue+=estimatedFare;byDriver[driverKey].totalProfit+=profit;

    const vehicleKey=clean(row.vehicle_unit)||'Unassigned';
    if(!byVehicle[vehicleKey])byVehicle[vehicleKey]={vehicleUnit:vehicleKey,vehicleType:clean(row.vehicle_type)||'Unknown',trips:0,totalCost:0,totalRevenue:0,totalProfit:0,driverPayCost:0,fuelCost:0,tollCost:0,maintenanceCost:0,insuranceCost:0,dispatchOverheadCost:0,cleaningCost:0,complianceCost:0,otherVariableCost:0};
    byVehicle[vehicleKey].trips+=1;byVehicle[vehicleKey].totalCost+=tripCost;byVehicle[vehicleKey].totalRevenue+=estimatedFare;byVehicle[vehicleKey].totalProfit+=profit;
    byVehicle[vehicleKey].driverPayCost+=driverPay;byVehicle[vehicleKey].fuelCost+=fuelCost;byVehicle[vehicleKey].tollCost+=tollCost;byVehicle[vehicleKey].maintenanceCost+=maintenanceCost;byVehicle[vehicleKey].insuranceCost+=insuranceCost;byVehicle[vehicleKey].dispatchOverheadCost+=dispatchOverheadCost;byVehicle[vehicleKey].cleaningCost+=cleaningCost;byVehicle[vehicleKey].complianceCost+=complianceCost;byVehicle[vehicleKey].otherVariableCost+=otherVariableCost;

    const serviceKey=clean(row.service)||'unknown';
    if(!byService[serviceKey])byService[serviceKey]={service:serviceKey,trips:0,totalCost:0,totalRevenue:0,totalProfit:0};
    byService[serviceKey].trips+=1;byService[serviceKey].totalCost+=tripCost;byService[serviceKey].totalRevenue+=estimatedFare;byService[serviceKey].totalProfit+=profit;

    const sourceKey=clean(row.booking_source)||'CUSTOMER';
    if(!bySource[sourceKey])bySource[sourceKey]={bookingSource:sourceKey,trips:0,totalCost:0,totalRevenue:0,totalProfit:0};
    bySource[sourceKey].trips+=1;bySource[sourceKey].totalCost+=tripCost;bySource[sourceKey].totalRevenue+=estimatedFare;bySource[sourceKey].totalProfit+=profit;

    const statusKey=clean(row.status)||'SUBMITTED';
    if(!byStatus[statusKey])byStatus[statusKey]={status:statusKey,trips:0,totalCost:0,totalRevenue:0,totalProfit:0};
    byStatus[statusKey].trips+=1;byStatus[statusKey].totalCost+=tripCost;byStatus[statusKey].totalRevenue+=estimatedFare;byStatus[statusKey].totalProfit+=profit;

    tripRows.push({
     reference:clean(row.reference),
     trip_date:String(row.trip_date||''),
     trip_time:clean(row.trip_time||''),
     service:serviceKey,
     driver_name:driverKey,
     vehicle_unit:vehicleKey,
     distance_miles:Number(distance.toFixed(2)),
     estimated_fare:Number(estimatedFare.toFixed(2)),
     cost_band:band,
     driver_pay:Number(driverPay.toFixed(2)),
     fuel_price_per_gallon:Number(fuelPricePerGallon.toFixed(3)),
     mpg_used:Number(mpgUsed.toFixed(2)),
     fuel_cost:Number(fuelCost.toFixed(2)),
    toll_cost:Number(tollCost.toFixed(2)),
    maintenance_cost:Number(maintenanceCost.toFixed(2)),
    insurance_cost:Number(insuranceCost.toFixed(2)),
    dispatch_overhead_cost:Number(dispatchOverheadCost.toFixed(2)),
    cleaning_cost:Number(cleaningCost.toFixed(2)),
    compliance_cost:Number(complianceCost.toFixed(2)),
    other_variable_cost:Number(otherVariableCost.toFixed(2)),
    other_cost_total:Number(otherCostTotal.toFixed(2)),
     trip_cost:Number(tripCost.toFixed(2)),
     profit:Number(profit.toFixed(2))
    });
   }

   const summary={
    trips:totalTrips,
    totalCost:Number(totalCost.toFixed(2)),
    totalRevenue:Number(totalRevenue.toFixed(2)),
    totalProfit:Number((totalRevenue-totalCost).toFixed(2)),
    averageCostPerTrip:totalTrips?Number((totalCost/totalTrips).toFixed(2)):0,
    averageRevenuePerTrip:totalTrips?Number((totalRevenue/totalTrips).toFixed(2)):0,
    averageProfitPerTrip:totalTrips?Number(((totalRevenue-totalCost)/totalTrips).toFixed(2)):0,
    driverLaborCost:Number(totalDriverPay.toFixed(2)),
    fuelCost:Number(totalFuelCost.toFixed(2)),
    tollCost:Number(totalTollCost.toFixed(2)),
    maintenanceCost:Number(totalMaintenanceCost.toFixed(2)),
    insuranceCost:Number(totalInsuranceCost.toFixed(2)),
    dispatchOverheadCost:Number(totalDispatchOverheadCost.toFixed(2)),
    cleaningCost:Number(totalCleaningCost.toFixed(2)),
    complianceCost:Number(totalComplianceCost.toFixed(2)),
    otherVariableCost:Number(totalOtherVariableCost.toFixed(2)),
    nonFuelVariableCost:Number((totalTollCost+totalMaintenanceCost+totalInsuranceCost+totalDispatchOverheadCost+totalCleaningCost+totalComplianceCost+totalOtherVariableCost).toFixed(2))
   };

     const filters=await getCostAnalyzerFilterOptions(options);

   return {
    period:{start:options.start,end:options.end,groupBy:options.groupBy,limit:options.limit,includeCancelled:options.includeCancelled},
    assumptions:{
     fuelPricePerGallon:Number(fuelPricePerGallon.toFixed(3)),
     fuelSource:fuelIndexPrice>0?'platform_fuel_index':'platform_fuel_baseline',
     defaultMpg,
     fuelOperationalBufferPct:Number(fuelBufferPct.toFixed(2)),
    tollCostPerTrip:Number(tollCostPerTrip.toFixed(2)),
    maintenanceCostPerMile:Number(maintenanceCostPerMile.toFixed(4)),
    insuranceCostPerTrip:Number(insuranceCostPerTrip.toFixed(2)),
    dispatchOverheadPerTrip:Number(dispatchOverheadPerTrip.toFixed(2)),
    cleaningCostPerTrip:Number(cleaningCostPerTrip.toFixed(2)),
    complianceCostPerTrip:Number(complianceCostPerTrip.toFixed(2)),
    otherVariableCostPerTrip:Number(otherVariableCostPerTrip.toFixed(2)),
     driverPayRates:DRIVER_PAY_RATES
    },
      filters,
    summary,
    series:Object.values(seriesMap).sort((a,b)=>String(a.bucket).localeCompare(String(b.bucket))).map((item)=>({bucket:item.bucket,trips:item.trips,totalCost:Number(item.totalCost.toFixed(2)),totalRevenue:Number(item.totalRevenue.toFixed(2)),totalProfit:Number(item.totalProfit.toFixed(2))})),
    breakdowns:{
     byDriver:rankBreakdown(byDriver,'driver'),
    byVehicle:Object.values(byVehicle).sort((a,b)=>b.totalCost-a.totalCost||b.trips-a.trips).map((item)=>({vehicleUnit:item.vehicleUnit,vehicleType:item.vehicleType,trips:item.trips,totalCost:Number(item.totalCost.toFixed(2)),totalRevenue:Number(item.totalRevenue.toFixed(2)),totalProfit:Number(item.totalProfit.toFixed(2)),averageCostPerTrip:item.trips?Number((item.totalCost/item.trips).toFixed(2)):0,driverPayCost:Number(item.driverPayCost.toFixed(2)),fuelCost:Number(item.fuelCost.toFixed(2)),tollCost:Number(item.tollCost.toFixed(2)),maintenanceCost:Number(item.maintenanceCost.toFixed(2)),insuranceCost:Number(item.insuranceCost.toFixed(2)),dispatchOverheadCost:Number(item.dispatchOverheadCost.toFixed(2)),cleaningCost:Number(item.cleaningCost.toFixed(2)),complianceCost:Number(item.complianceCost.toFixed(2)),otherVariableCost:Number(item.otherVariableCost.toFixed(2))})),
     byService:rankBreakdown(byService,'service'),
     bySource:rankBreakdown(bySource,'bookingSource'),
     byStatus:rankBreakdown(byStatus,'status')
    },
    trips:tripRows
   };
  }

  async function listAdminEmails(){
   const rowset=await query(`SELECT DISTINCT lower(trim(email)) AS email FROM users WHERE role='ADMIN' AND active=true AND email IS NOT NULL AND trim(email)<>''`).catch(()=>({rows:[]}));
   const emails=new Set((rowset.rows||[]).map((row)=>clean(row.email).toLowerCase()).filter(Boolean));
   if(clean(process.env.NEXUS_ADMIN_EMAIL))emails.add(clean(process.env.NEXUS_ADMIN_EMAIL).toLowerCase());
   emails.add('admin@nexusmt.com');
   return Array.from(emails);
  }

  async function sendCostAnalyzerReport(analytics,requestedBy='Admin'){
   const summary=analytics.summary||{};
   const period=analytics.period||{};
   const topVehicle=analytics.breakdowns?.byVehicle?.[0];
   const topDriver=analytics.breakdowns?.byDriver?.[0];
   const title=`📊 Cost Analyzer Report — ${period.start} to ${period.end}`;
   const teamsText=[
    `**Cost Analyzer** (${period.start} → ${period.end})`,
    `- **Trips:** ${summary.trips||0}`,
    `- **Total Cost:** $${Number(summary.totalCost||0).toFixed(2)}`,
    `- **Total Revenue:** $${Number(summary.totalRevenue||0).toFixed(2)}`,
    `- **Total Profit:** $${Number(summary.totalProfit||0).toFixed(2)}`,
      `- **Driver Labor:** $${Number(summary.driverLaborCost||0).toFixed(2)}`,
      `- **Fuel:** $${Number(summary.fuelCost||0).toFixed(2)}`,
      `- **Tolls:** $${Number(summary.tollCost||0).toFixed(2)}`,
      `- **Other Variable Costs:** $${Number(summary.nonFuelVariableCost||0).toFixed(2)}`,
    topVehicle?`- **Highest Cost Vehicle:** ${topVehicle.vehicleUnit} ($${Number(topVehicle.totalCost||0).toFixed(2)})`:null,
    topDriver?`- **Highest Cost Driver:** ${topDriver.driver} ($${Number(topDriver.totalCost||0).toFixed(2)})`:null,
    `- **Requested by:** ${requestedBy}`
   ].filter(Boolean).join('\n');
  const html=`<h2 style="color:#082f49">Cost Analyzer Report</h2><p><strong>Period:</strong> ${period.start} to ${period.end}</p><table style="width:100%;border-collapse:collapse;margin:12px 0"><tr><td style="padding:8px;font-weight:700;border:1px solid #dbe5ed">Trips</td><td style="padding:8px;border:1px solid #dbe5ed">${summary.trips||0}</td></tr><tr><td style="padding:8px;font-weight:700;border:1px solid #dbe5ed">Total Cost</td><td style="padding:8px;border:1px solid #dbe5ed">$${Number(summary.totalCost||0).toFixed(2)}</td></tr><tr><td style="padding:8px;font-weight:700;border:1px solid #dbe5ed">Total Revenue</td><td style="padding:8px;border:1px solid #dbe5ed">$${Number(summary.totalRevenue||0).toFixed(2)}</td></tr><tr><td style="padding:8px;font-weight:700;border:1px solid #dbe5ed">Total Profit</td><td style="padding:8px;border:1px solid #dbe5ed">$${Number(summary.totalProfit||0).toFixed(2)}</td></tr><tr><td style="padding:8px;font-weight:700;border:1px solid #dbe5ed">Driver Labor Cost</td><td style="padding:8px;border:1px solid #dbe5ed">$${Number(summary.driverLaborCost||0).toFixed(2)}</td></tr><tr><td style="padding:8px;font-weight:700;border:1px solid #dbe5ed">Fuel Cost</td><td style="padding:8px;border:1px solid #dbe5ed">$${Number(summary.fuelCost||0).toFixed(2)}</td></tr><tr><td style="padding:8px;font-weight:700;border:1px solid #dbe5ed">Toll Cost</td><td style="padding:8px;border:1px solid #dbe5ed">$${Number(summary.tollCost||0).toFixed(2)}</td></tr><tr><td style="padding:8px;font-weight:700;border:1px solid #dbe5ed">Other Variable Costs</td><td style="padding:8px;border:1px solid #dbe5ed">$${Number(summary.nonFuelVariableCost||0).toFixed(2)}</td></tr></table><p><strong>Top vehicle by cost:</strong> ${topVehicle?`${topVehicle.vehicleUnit} ($${Number(topVehicle.totalCost||0).toFixed(2)})`:'N/A'}</p><p><strong>Top driver by cost:</strong> ${topDriver?`${topDriver.driver} ($${Number(topDriver.totalCost||0).toFixed(2)})`:'N/A'}</p><p style="color:#62758a">Generated by ${requestedBy}</p>`;

   const emails=await listAdminEmails();
   const [emailResult,teamsResult]=await Promise.allSettled([
    sendEmail(emails,`Nexus Cost Analyzer Report — ${period.start} to ${period.end}`,html),
    sendTeamsAlert(teamsText,title)
   ]);
   return {
    recipients:emails,
    email:emailResult.status==='fulfilled'?emailResult.value:{status:'failed',error:emailResult.reason?.message},
    teams:teamsResult.status==='fulfilled'?teamsResult.value:{status:'failed',error:teamsResult.reason?.message}
   };
  }

function toRevenueExportCsv(rows){
 const header=['reference','trip_date','trip_time','service','booking_source','status','payment_status','estimated_fare','deposit_amount','balance_due','cancellation_fee_amount','driver_name','vehicle_unit'];
 const escape=(value)=>{
  const str=String(value??'');
  return /[",\n]/.test(str)?`"${str.replaceAll('"','""')}"`:str;
 };
 return [header.join(','),...rows.map((row)=>header.map((key)=>escape(row[key])).join(','))].join('\n');
}

function mergePricing(input,defaults=DEFAULT_PRICING){
 const base=JSON.parse(JSON.stringify(defaults));
 if(!input||typeof input!=='object')return base;
 for(const key of Object.keys(base)){
  const src=input[key]||{};
  base[key]={
   label:clean(src.label)||base[key].label,
   base:n(src.base,base[key].base),
   includedMiles:n(src.includedMiles,base[key].includedMiles),
   perMile:n(src.perMile,base[key].perMile),
   waitPer15:n(src.waitPer15,base[key].waitPer15)
  };
 }
 return base;
}

// Field-by-field merge of the competitive fare rules over their defaults,
// mirroring mergePricing for the gov set. Only the competitive card's own
// charge fields may be stored; operational settings always follow the
// standard fare rules they were derived from.
function mergeGovFareRules(input,stdFareRules){
 const base=defaultGovFareRules(stdFareRules);
 if(!input||typeof input!=='object')return base;
 base.fuelSurchargePerMile=clamp(n(input.fuelSurchargePerMile,base.fuelSurchargePerMile),0,25);
 base.afterHoursSurchargePct=clamp(n(input.afterHoursSurchargePct,base.afterHoursSurchargePct),0,100);
 base.weekendSurchargePct=clamp(n(input.weekendSurchargePct,base.weekendSurchargePct),0,100);
 base.holidaySurchargePct=clamp(n(input.holidaySurchargePct,base.holidaySurchargePct),0,100);
 base.deadheadRatePct=clamp(n(input.deadheadRatePct,base.deadheadRatePct),0,100);
 base.shortNoticeSurchargePct=clamp(n(input.shortNoticeSurchargePct,base.shortNoticeSurchargePct),0,100);
 base.cardProcessingFeePct=clamp(n(input.cardProcessingFeePct,base.cardProcessingFeePct),0,20);
 base.freeWaitMinutes=clamp(n(input.freeWaitMinutes,base.freeWaitMinutes),0,240);
 base.trafficOverageFeePerHour=clamp(n(input.trafficOverageFeePerHour,base.trafficOverageFeePerHour),0,1000);
 if(input.vehicleFuelRatesPerMile&&typeof input.vehicleFuelRatesPerMile==='object'){
  base.vehicleFuelRatesPerMile=Object.fromEntries(Object.entries(base.vehicleFuelRatesPerMile).map(([key,rate])=>[key,clamp(n(input.vehicleFuelRatesPerMile[key],rate),0,25)]));
 }
 if(input.servicePolicies&&typeof input.servicePolicies==='object'){
  base.servicePolicies=Object.fromEntries(Object.entries(base.servicePolicies).map(([key,policy])=>{
   const src=input.servicePolicies[key]||{};
   return [key,{...policy,
    freeWaitMinutes:clamp(n(src.freeWaitMinutes,policy.freeWaitMinutes),0,240),
    afterHoursSurchargePct:clamp(n(src.afterHoursSurchargePct,policy.afterHoursSurchargePct),0,100),
    weekendSurchargePct:clamp(n(src.weekendSurchargePct,policy.weekendSurchargePct),0,100),
    holidaySurchargePct:clamp(n(src.holidaySurchargePct,policy.holidaySurchargePct),0,100),
    trafficOverageFeePerHour:clamp(n(src.trafficOverageFeePerHour,policy.trafficOverageFeePerHour),0,1000)}];
  }));
 }
 return base;
}

function mergeServicePolicies(input,freeWaitMinutes=15,waitingPolicyVersion=2,serviceTravelPolicyVersion=0){
 const base=JSON.parse(JSON.stringify(DEFAULT_SERVICE_POLICIES));
 if(!input||typeof input!=='object')input={};
 for(const key of Object.keys(base)){
  const src=input[key]||{};
  base[key]={
   freeWaitMinutes:waitingPolicyVersion>=2?clamp(n(src.freeWaitMinutes,freeWaitMinutes),0,240):15,
   speedReductionMph:NexusFare.travelPolicy(key,{serviceTravelPolicyVersion,servicePolicies:{[key]:src}}).speedReductionMph,
   transitionBufferMinutes:clamp(n(src.transitionBufferMinutes,NexusFare.travelPolicy(key).transitionBufferMinutes),0,120),
   pickupPreparationMinutes:clamp(n(src.pickupPreparationMinutes,NexusTripTiming.policy(key).pickupMinutes),0,180),
   dropoffHandoffMinutes:clamp(n(src.dropoffHandoffMinutes,NexusTripTiming.policy(key).handoffMinutes),0,180),
   cancellationFee:clamp(n(src.cancellationFee,base[key].cancellationFee),0,10000),
   noShowFee:clamp(n(src.noShowFee,base[key].noShowFee),0,10000),
   trafficOverageFeePerHour:clamp(n(src.trafficOverageFeePerHour,base[key].trafficOverageFeePerHour),0,1000),
   returnMilesInclusionPct:clamp(n(src.returnMilesInclusionPct,base[key].returnMilesInclusionPct),0,100),
   afterHoursSurchargePct:clamp(n(src.afterHoursSurchargePct,base[key].afterHoursSurchargePct),0,100),
   weekendSurchargePct:clamp(n(src.weekendSurchargePct,base[key].weekendSurchargePct),0,100),
   holidaySurchargePct:clamp(n(src.holidaySurchargePct,base[key].holidaySurchargePct),0,100)
  };
 }
 return base;
}

function resolveServicePolicyKey(service){
 const raw=String(service||'').trim().toLowerCase();
 if(!raw)return 'ambulatory';
 if(DEFAULT_SERVICE_POLICIES[raw])return raw;
 if(raw==='cct'||raw.includes('critical')||raw.includes('high-acuity')||raw.includes('high acuity')||raw.includes('icu'))return 'facility_transfer_critical';
 if(raw.includes('interfacility')&&(raw.includes('als')||raw.includes('critical')||raw.includes('icu')||raw.includes('cct')))return 'facility_transfer_critical';
 if(raw.includes('facility')&&raw.includes('transfer'))return 'facility_transfer';
 if(raw.includes('interfacility')||raw==='ift')return 'facility_transfer';
 if(raw.includes('wheel'))return 'wheelchair';
 if(raw.includes('ambul'))return 'ambulatory';
 if(raw.includes('broda'))return 'broda';
 if(raw.includes('stretcher'))return 'stretcher';
 if(raw.includes('bariatric'))return 'bariatric';
 if(raw.includes('als ii')||raw.includes('als2'))return 'als2';
 if(raw.includes('als i')||raw.includes('als1'))return 'als1';
 if(raw.includes('bls'))return 'bls';
 return 'ambulatory';
}

function mergePlatformSettings(raw){
 const src=raw&&typeof raw==='object'?raw:{};
 const fareSrc=src.fareRules&&typeof src.fareRules==='object'?src.fareRules:{};
 const orgSrc=src.organization&&typeof src.organization==='object'?src.organization:{};
 const services=Array.isArray(src.activeServices)?src.activeServices:DEFAULT_PLATFORM_SETTINGS.activeServices;
 const normalizedServices=services.map(x=>String(x||'').toUpperCase()).filter(Boolean);
 if(!normalizedServices.includes('FACILITY_TRANSFER')) normalizedServices.push('FACILITY_TRANSFER');
 if(!normalizedServices.includes('FACILITY_TRANSFER_CRITICAL')) normalizedServices.push('FACILITY_TRANSFER_CRITICAL');
 const merged={
  pricing:mergePricing(src.pricing),
  pricingGov:mergePricing(src.pricingGov,DEFAULT_PRICING_GOV),
  fareRules:{
   minimumFare:clamp(n(fareSrc.minimumFare,DEFAULT_PLATFORM_SETTINGS.fareRules.minimumFare),0,10000),
    fuelSurchargePerMile:clamp(n(fareSrc.fuelSurchargePerMile,DEFAULT_PLATFORM_SETTINGS.fareRules.fuelSurchargePerMile),0,25),
    vehicleFuelRatesPerMile:Object.fromEntries(Object.entries(DEFAULT_PLATFORM_SETTINGS.fareRules.vehicleFuelRatesPerMile).map(([vehicleClass,defaultRate])=>[vehicleClass,clamp(n(fareSrc.vehicleFuelRatesPerMile?.[vehicleClass],defaultRate),0,25)])),
    ambulatoryFuelProfile:['land_rover','gasoline_sedan','hybrid_sedan','electric_public','electric_home','electric_depot'].includes(fareSrc.ambulatoryFuelProfile)?fareSrc.ambulatoryFuelProfile:'land_rover',
    vehicleFuelProfiles:Object.fromEntries(Object.entries(fareSrc.vehicleFuelProfiles||{}).filter(([unit,profile])=>/^[A-Za-z0-9-]{1,64}$/.test(unit)&&Object.prototype.hasOwnProperty.call(NexusFare.fuelProfiles,profile))),
    fuelPricingMode:String(fareSrc.fuelPricingMode||DEFAULT_PLATFORM_SETTINGS.fareRules.fuelPricingMode).toUpperCase()==='AUTO'?'AUTO':'MANUAL',
    fuelIndexSource:clean(fareSrc.fuelIndexSource)||DEFAULT_PLATFORM_SETTINGS.fareRules.fuelIndexSource,
    fuelIndexSeriesId:clean(fareSrc.fuelIndexSeriesId)||DEFAULT_PLATFORM_SETTINGS.fareRules.fuelIndexSeriesId,
    fuelIndexPricePerGallon:clamp(n(fareSrc.fuelIndexPricePerGallon,DEFAULT_PLATFORM_SETTINGS.fareRules.fuelIndexPricePerGallon),0,25),
    fuelBaselinePricePerGallon:clamp(n(fareSrc.fuelBaselinePricePerGallon,DEFAULT_PLATFORM_SETTINGS.fareRules.fuelBaselinePricePerGallon),0,25),
    fuelEfficiencyMpg:clamp(n(fareSrc.fuelEfficiencyMpg,DEFAULT_PLATFORM_SETTINGS.fareRules.fuelEfficiencyMpg),1,50),
    fuelOperationalBufferPct:clamp(n(fareSrc.fuelOperationalBufferPct,DEFAULT_PLATFORM_SETTINGS.fareRules.fuelOperationalBufferPct),0,200),
    tollCostPerTrip:clamp(n(fareSrc.tollCostPerTrip,DEFAULT_PLATFORM_SETTINGS.fareRules.tollCostPerTrip),0,1000),
    maintenanceCostPerMile:clamp(n(fareSrc.maintenanceCostPerMile,DEFAULT_PLATFORM_SETTINGS.fareRules.maintenanceCostPerMile),0,100),
    insuranceCostPerTrip:clamp(n(fareSrc.insuranceCostPerTrip,DEFAULT_PLATFORM_SETTINGS.fareRules.insuranceCostPerTrip),0,1000),
    dispatchOverheadPerTrip:clamp(n(fareSrc.dispatchOverheadPerTrip,DEFAULT_PLATFORM_SETTINGS.fareRules.dispatchOverheadPerTrip),0,1000),
    cleaningCostPerTrip:clamp(n(fareSrc.cleaningCostPerTrip,DEFAULT_PLATFORM_SETTINGS.fareRules.cleaningCostPerTrip),0,1000),
    complianceCostPerTrip:clamp(n(fareSrc.complianceCostPerTrip,DEFAULT_PLATFORM_SETTINGS.fareRules.complianceCostPerTrip),0,1000),
    otherVariableCostPerTrip:clamp(n(fareSrc.otherVariableCostPerTrip,DEFAULT_PLATFORM_SETTINGS.fareRules.otherVariableCostPerTrip),0,1000),
    fuelLastUpdatedAt:fareSrc.fuelLastUpdatedAt?String(fareSrc.fuelLastUpdatedAt):null,
   afterHoursSurchargePct:clamp(n(fareSrc.afterHoursSurchargePct,DEFAULT_PLATFORM_SETTINGS.fareRules.afterHoursSurchargePct),0,100),
   weekendSurchargePct:clamp(n(fareSrc.weekendSurchargePct,DEFAULT_PLATFORM_SETTINGS.fareRules.weekendSurchargePct),0,100),
   holidaySurchargePct:clamp(n(fareSrc.holidaySurchargePct,DEFAULT_PLATFORM_SETTINGS.fareRules.holidaySurchargePct),0,100),
   cancellationFee:clamp(n(fareSrc.cancellationFee,DEFAULT_PLATFORM_SETTINGS.fareRules.cancellationFee),0,10000),
  cancellationWindowHours:clamp(n(fareSrc.cancellationWindowHours,DEFAULT_PLATFORM_SETTINGS.fareRules.cancellationWindowHours),0,240),
  cancellationLeadHours:clamp(n(fareSrc.cancellationLeadHours,DEFAULT_PLATFORM_SETTINGS.fareRules.cancellationLeadHours),0,720),
   noShowFee:clamp(n(fareSrc.noShowFee,DEFAULT_PLATFORM_SETTINGS.fareRules.noShowFee),0,10000),
   freeWaitMinutes:Number(fareSrc.waitingPolicyVersion)>=2?clamp(n(fareSrc.freeWaitMinutes,15),0,240):15,
   waitingPolicyVersion:2,
   serviceTravelPolicyVersion:4,
   serviceSpeedModel:'CRUISING_CEILING',cruisingReferenceSpeedMph:clamp(n(fareSrc.cruisingReferenceSpeedMph,65),40,85),
   minimumPlanningSpeedMph:clamp(n(fareSrc.minimumPlanningSpeedMph,5),1,30),
   smartTiming:{enabled:fareSrc.smartTiming?.enabled!==false,checkInLeadMinutes:clamp(n(fareSrc.smartTiming?.checkInLeadMinutes,15),0,120),reliabilityBufferMinutes:clamp(n(fareSrc.smartTiming?.reliabilityBufferMinutes,5),0,60),minimumHistorySamples:clamp(n(fareSrc.smartTiming?.minimumHistorySamples,10),5,100),historyPercentile:clamp(n(fareSrc.smartTiming?.historyPercentile,85),80,90)},
   deadheadRatePct:clamp(n(fareSrc.deadheadRatePct,50),0,100),
   shortNoticeHours:clamp(n(fareSrc.shortNoticeHours,24),0,168),
   shortNoticeSurchargePct:clamp(n(fareSrc.shortNoticeSurchargePct,30),0,100),
   cardProcessingFeePct:clamp(n(fareSrc.cardProcessingFeePct,3),0,20),
   mileageRoundingRule:['EXACT','TENTH_MILE','WHOLE_MILE'].includes(String(fareSrc.mileageRoundingRule||''))?String(fareSrc.mileageRoundingRule):DEFAULT_PLATFORM_SETTINGS.fareRules.mileageRoundingRule,
   telemetryRefreshSeconds:clamp(n(fareSrc.telemetryRefreshSeconds,DEFAULT_PLATFORM_SETTINGS.fareRules.telemetryRefreshSeconds),5,120),
  maxBookingDistanceMiles:clamp(n(fareSrc.maxBookingDistanceMiles,DEFAULT_PLATFORM_SETTINGS.fareRules.maxBookingDistanceMiles),5,500),
  returnMilesThreshold:clamp(n(fareSrc.returnMilesThreshold,DEFAULT_PLATFORM_SETTINGS.fareRules.returnMilesThreshold),0,500),
  returnMilesInclusionPct:clamp(n(fareSrc.returnMilesInclusionPct,DEFAULT_PLATFORM_SETTINGS.fareRules.returnMilesInclusionPct),0,100),
  trafficOverageFeePerHour:clamp(n(fareSrc.trafficOverageFeePerHour,DEFAULT_PLATFORM_SETTINGS.fareRules.trafficOverageFeePerHour),0,1000),
  trafficOverageGraceMinutes:clamp(n(fareSrc.trafficOverageGraceMinutes,DEFAULT_PLATFORM_SETTINGS.fareRules.trafficOverageGraceMinutes),0,180),
  servicePolicies:mergeServicePolicies(fareSrc.servicePolicies,clamp(n(fareSrc.freeWaitMinutes,15),0,240),Number(fareSrc.waitingPolicyVersion)||0,Number(fareSrc.serviceTravelPolicyVersion)||0)
  },
  organization:{
   name:clean(orgSrc.name)||DEFAULT_PLATFORM_SETTINGS.organization.name,
   phone:clean(orgSrc.phone)||DEFAULT_PLATFORM_SETTINGS.organization.phone,
   email:clean(orgSrc.email)||DEFAULT_PLATFORM_SETTINGS.organization.email,
    website:clean(orgSrc.website)||DEFAULT_PLATFORM_SETTINGS.organization.website,
    yardAddress:clean(orgSrc.yardAddress)||DEFAULT_PLATFORM_SETTINGS.organization.yardAddress,
    preTripInspectionMinutes:clamp(n(orgSrc.preTripInspectionMinutes,DEFAULT_PLATFORM_SETTINGS.organization.preTripInspectionMinutes),0,180)
  },
  activeServices:normalizedServices
 };
 merged.fareRulesGov=mergeGovFareRules(src.fareRulesGov,merged.fareRules);
 return merged;
}

async function readPlatformSettings(){
 await ensureSettingsTable();
 const r=await query(`SELECT value FROM system_settings WHERE key='platform' LIMIT 1`);
 if(!r.rows[0]){
  const merged=mergePlatformSettings(DEFAULT_PLATFORM_SETTINGS);
  await query(`INSERT INTO system_settings(key,value) VALUES('platform',$1::jsonb)`,[JSON.stringify(merged)]);
  return merged;
 }
 return mergePlatformSettings(r.rows[0].value);
}

async function writePlatformSettings(payload,userId){
 const merged=mergePlatformSettings(payload);
 await ensureSettingsTable();
 await query(`INSERT INTO system_settings(key,value,updated_by,updated_at) VALUES('platform',$1::jsonb,$2,now()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()`,[JSON.stringify(merged),userId||null]);
 return merged;
}

async function sendEmail(to,subject,html){return Email.sendEmail(to,subject,html);}
function promotionHash(value){return crypto.createHash('sha256').update(clean(value).toUpperCase()).digest('hex');}
const PERCENT_PROMOTION_HASHES=`57b75610b8912ac7c24735aa88a6c4b12aedad762c349b29dca7f94c98e5159b:5 7310639b835683b845846b68300a9aefa7af1d744d79d18626d484039adfdb88:5 2754458494e645aac2a2378bd4a0b9bd9a13f74a4b486c73c2f66672343e4285:5 e86dd8770fa39fb76234391576bc56b2f7edce322c8543554aad8c536cc9dc9d:5 7b73e2c2f8037b198417ac930a4a7c4ce7bfec6ea84a60a76747e201abea645c:5 10cc5128938bfcbca21c688a0a5385fa320a693a1737e3ca79303d00d9fd31ce:5 2b4f32cdd96390aa209834605abe9512e65a9377891a95b36c2f10d03b0def5d:5 3ded4e85d4e5987c5f557d485746b19652971bb9320e57559e7e92f6e9246685:5 9e9f4a7c686cb4653a7aefb62ec367b2a394780551d8a65bcda520d8f947fc68:5 f07ddfba2b62947197202060556d3a73af5677a5dd7e354657ba7d87a131a3d3:5
0501cc012f61297398aa3250c6a968b9657ad42101cbe63d6dd0e6228a2dc5f8:10 f9534c0480cfb7c1d4d1d56aa6706e7ceb3b4845fc481dce1ae420c045702bf3:10 3f4a96a25cb22956b5bdb22f69eb99f64b52753f8a703f441eb6ef11f1c63a5d:10 d0bd665441f77522f3c18ce7977c5ca33307dd6405771566a49ee6a99f01e5b3:10 a905808d9f71fb57afa6150371d09ea3e8a88401b7b3d4c458494cf859173a5f:10 5947e1af28cbe4922b81b95acd537341ab7f86d4935ebb9e494ddd7cef13a8ab:10 d3c25999e3b1bd693731bc759850fa33a1839fb77ffb26bdcfea89fd95f58630:10 8ab63227df015275d195dee657d3693c1f2121fea62bf54a065052fedac0010d:10 4eb2688c8676695dd3e5dc6488313eb2b3169022269fd23fd754f42fb5d6555d:10 a51a0b55328211c3a3fd308a7722ccfbb9453d5c6560447fee4edea1b6007687:10
10b4236a8cd67787dfe8b0358e1c3a342ea08559febe7b4e8be9aa5ce47ada94:20 aa0a1eb25349bd3f7784f7b8692ac34169a932e18a6a55ea4708b784c43089c1:20 17f155cd8f16acc911b07b6ab56be4f1f1b4e5f0ca3ffeb1e96ff58aad3d3ecd:20 823edb2bc5647eae416e258a00aad8d8f93134b6d4010ae599a4b052028ff7c7:20 ab1e42a6c24391f3faa8c891b5dd4ad91aaba3817ad3d4138a6b0531b067be86:20 c7328a37d7e1c8f98d31c4e9a3fcf023bb818271da5c7edfd510862321b2c010:20 af7f3d3f072b977ab8cd2330113f3153422ff53fceb8a35e89f362c45b24abbd:20 24119d51698d2cbcea84b3edfb6729432c1d3563babc9413471827cde572f45f:20 3774d3fc1ee76f3563761cffdcd1b98f0dd92dd34ae730c39be9462ee554a1c1:20 3e5de1ea6624a3be199ec1b182d446ab270bf02d0316368a350e74075796134a:20
3baebf4d5ecda1257774fa7a439dac51727eceb21ed256f09e825b50baee5f68:30 164fb00d4040e93721fb39a35603e5bb60bdba95d977ed67b653fbb7855da9c1:30 2c88a5c279ed4c3d720c43901608481c7451a7b6a7b07926b1dd4924d53c8f40:30 4e8c902fe968384de94db26b1f204ac06937903c4fe43400b0d69d48ae719d86:30 fb1964d19b34d7c07069e065c7c79ea85998438b34ca26d516dcf3c580ef855f:30 0263d5883274c3027fb3338ae4547916fa51e33506bc77ea01d875edb72cbcf6:30 42479f237b7d4d1bc2bc6f78b34ecb651531cdddcf8ac0a14e98a8246aa786f0:30 dcf22a2c629805de6aca632a6078cb2e6198e82d01fc5401148a2313a8e39124:30 635786b1caa5f6e698ba88a93bf1d252999cd19e32e1fd9ed7d0d6abfde59760:30 63a4ebab46cec6b97ff1e452a685666cf344ce352a20258ede906a5cec0719f9:30
2f7c26de0e2f8d7a0ccde1ad02f7d41fc5897edc579c88d69f38c0baf84e6b85:40 e41d82bcbbd7ee9e4b1754763ee01ddfb554d9be03f3c5e485000434a17f124a:40 6e16e64fc71cbebdeb6aeaaf6b268e692e3519f1cd3145b86c3f11758d37a202:40 d7ad739b79d35ac18a145916c699eb7d6ffeb993d1824dfb3e9058c1194ed05d:40 a3032fbd39b24b33d26a55aa24677e4b21c6afcde94b094df8eaa73214877a67:40 8e56f45f25e3bc4dd32ef69fc8a64938f68cbf8da70d546e716b59cd1f92d43f:40 1256ea0202b1c001398e0613caf566b81aceb54b51b56972016e4be8786e0368:40 55f97497e7bea7c43c5d6107e1ea8ffecae8af221b17a8e417b4080a5a75da23:40 438f213bc813ee592cb33946adc0d2a50a926aec5c1669e728bbb9cfa0ad3a9e:40 694a4fcb6a414db940141ad97feb546214816fff38c4d6b254a5e525b14147e8:40`.split(/\s+/).map(value=>{const [hash,pct]=value.split(':');return {hash,pct:Number(pct)}});
async function ensureBookingPromotionsSchema(){
 await query(`CREATE TABLE IF NOT EXISTS booking_promotions (id bigserial PRIMARY KEY,code_hash text NOT NULL UNIQUE,display_code text NOT NULL,description text,service text NOT NULL,trip_date date NOT NULL,fixed_total numeric(12,2) NOT NULL CHECK (fixed_total >= 0),active boolean NOT NULL DEFAULT true,redeemed_booking_reference text,redeemed_at timestamptz,created_at timestamptz NOT NULL DEFAULT now())`);
 await query('ALTER TABLE bookings ADD COLUMN IF NOT EXISTS promotion_code text');
 await query('ALTER TABLE bookings ADD COLUMN IF NOT EXISTS fare_before_promotion numeric(12,2)');
 await query('ALTER TABLE bookings ADD COLUMN IF NOT EXISTS promotion_discount numeric(12,2) NOT NULL DEFAULT 0');
 await query('ALTER TABLE booking_promotions ALTER COLUMN service DROP NOT NULL');
 await query('ALTER TABLE booking_promotions ALTER COLUMN trip_date DROP NOT NULL');
 await query('ALTER TABLE booking_promotions ALTER COLUMN fixed_total DROP NOT NULL');
 await query('ALTER TABLE booking_promotions ADD COLUMN IF NOT EXISTS percent_off numeric(5,2)');
 await query(`INSERT INTO booking_promotions(code_hash,display_code,description,service,trip_date,fixed_total) VALUES($1,'SEP10-1995-NEXUS','Negotiated stretcher ride total','stretcher',DATE '2026-09-10',1995.00) ON CONFLICT(code_hash) DO NOTHING`,[promotionHash('SEP10-1995-NEXUS')]);
 await query("UPDATE booking_promotions SET active=false WHERE percent_off IS NOT NULL AND display_code ~ '^NEXUS[0-9]+-'");
 const params=[],rows=PERCENT_PROMOTION_HASHES.map(({hash,pct},index)=>{params.push(hash,`Single-use ${pct}% coupon`,pct);const n=index*3;return `($${n+1},$${n+2},$${n+2},NULL,NULL,NULL,$${n+3}::numeric)`;});
 await query(`INSERT INTO booking_promotions(code_hash,display_code,description,service,trip_date,fixed_total,percent_off) VALUES ${rows.join(',')} ON CONFLICT(code_hash) DO NOTHING`,params);
}

const {OUTREACH_CAMPAIGN,EMERGENCY_PLAN_ROUND,WEDNESDAY_AGREEMENT_BROADCAST,BOOSTED_VIDEO_BROADCAST,outreachHtml}=require('./_shared/outreach-content.cjs');
const Outreach=require('./_shared/outreach-automation.cjs');
const boostedVideoAudience=require('../../data/boosted-video-outreach-audience.json');
const outreachAutomation=Outreach.createAutomation({query});
const outreachRoundAutomation=Outreach.createAutomation({query,campaignDef:EMERGENCY_PLAN_ROUND});
const outreachWednesdayAutomation=Outreach.createAutomation({query,campaignDef:WEDNESDAY_AGREEMENT_BROADCAST});
const outreachVideoAutomation=Outreach.createAutomation({query,campaignDef:BOOSTED_VIDEO_BROADCAST,recipients:boostedVideoAudience.recipients});
function outreachRoundSummary(round){return {id:round.campaign.id,name:round.campaign.name,subject:round.campaign.subject,status:round.campaign.status,sendWindow:round.campaign.sendWindow,sendDates:round.campaign.sendDates||null,previewHtml:round.previewHtml,automation:{enabled:round.automation.enabled,initialSent:round.automation.initialSent,replied:round.automation.replied,suppressed:round.automation.suppressed,lastRunAt:round.automation.lastRunAt,error:round.automation.error,dailyInitialLimit:round.automation.dailyInitialLimit}};}
async function outreachDashboardWithRounds(){
 const data=await outreachAutomation.dashboard();
 data.rounds=[];
 try{data.rounds.push(outreachRoundSummary(await outreachRoundAutomation.dashboard()));}catch{}
 try{data.rounds.push(outreachRoundSummary(await outreachWednesdayAutomation.dashboard()));}catch{}
 try{data.rounds.push(outreachRoundSummary(await outreachVideoAutomation.dashboard()));}catch{}
 return data;
}
async function sendOutreachTestEmail(){return Email.sendEmail(OUTREACH_CAMPAIGN.testRecipient,`TEST — ${OUTREACH_CAMPAIGN.subject}`,outreachHtml('Test Recipient','Test Facility'),{broadcast:true,fromEmail:OUTREACH_CAMPAIGN.fromEmail,fromName:OUTREACH_CAMPAIGN.fromName,replyTo:OUTREACH_CAMPAIGN.replyTo});}
async function ensurePasswordResetColumns(){
 await query('ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password boolean DEFAULT false').catch(()=>{});
 await query('ALTER TABLE users ADD COLUMN IF NOT EXISTS password_reset_token text').catch(()=>{});
 await query('ALTER TABLE users ADD COLUMN IF NOT EXISTS password_reset_expires timestamptz').catch(()=>{});
 await query('ALTER TABLE users ADD COLUMN IF NOT EXISTS password_reset_used boolean DEFAULT false').catch(()=>{});
 await query('CREATE INDEX IF NOT EXISTS idx_users_reset_token ON users(password_reset_token) WHERE password_reset_token IS NOT NULL').catch(()=>{});
}
async function resolveDriverContacts({driverName='',driverScopeId='',driverEmail='',driverPhone='',driverUserId=''}){
 if(clean(driverEmail)&&clean(driverPhone))return {driverEmail:clean(driverEmail),driverPhone:clean(driverPhone)};
 const name=clean(driverName);
 const scopeId=clean(driverScopeId);
 if(!name&&!scopeId&&!driverUserId&&!clean(driverEmail))return {driverEmail:clean(driverEmail),driverPhone:clean(driverPhone)};
 const result=await query(
  `SELECT email, phone
   FROM users
   WHERE active=true
     AND ((NULLIF($4,'') IS NOT NULL AND id::text=$4) OR (NULLIF($4,'') IS NULL AND (
       (NULLIF($1,'') IS NOT NULL AND lower(trim(display_name))=lower(trim($1)))
       OR (NULLIF($2,'') IS NOT NULL AND scope_id=$2)
       OR (NULLIF($3,'') IS NOT NULL AND lower(trim(email))=lower(trim($3)))
     )))
   ORDER BY updated_at DESC
   LIMIT 1`,
  [name, scopeId, clean(driverEmail),clean(driverUserId)]
 ).catch(()=>({rows:[]}));
 const row=result.rows?.[0]||{};
 return {driverEmail:clean(driverEmail||row.email||''),driverPhone:clean(driverPhone||row.phone||'')};
}
async function notifyAssignedDriver(booking,options={}){
 const driverName=clean(options.driverName||booking?.driver_name||booking?.driverName||'');
 const driverScopeId=clean(options.driverScopeId||booking?.driver_scope_id||booking?.driverScopeId||'');
 let driverEmail=clean(options.driverEmail||booking?.driver_email||booking?.driverEmail||'');
 let driverPhone=clean(options.driverPhone||booking?.driver_phone||booking?.driverPhone||'');
 const vehicleUnit=clean(options.vehicleUnit||booking?.vehicle_unit||booking?.vehicleUnit||'');
 const tripDate=clean(booking?.trip_date||booking?.date||'');
 const tripTime=clean(booking?.trip_time||booking?.time||'');
 const pickupTime=clean(booking?.pickup_time||booking?.pickupTime||booking?.submittedAppointmentTime||booking?.appointmentTime||tripTime||'');
 const checkInTime=clean(booking?.check_in_time||booking?.checkInTime||'');
 const pickup=clean(booking?.pickup||'');
 const destination=clean(booking?.destination||'');
 const driverConfirmedRate=Number(booking?.broker_accepted_rate??booking?.brokerAcceptedRate);
 const driverConfirmedRateText=Number.isFinite(driverConfirmedRate)&&driverConfirmedRate>0?` Driver confirmed rate: $${driverConfirmedRate.toFixed(2)}.`:'';
 const reference=clean(booking?.reference||'');
 const resolved=await resolveDriverContacts({driverName,driverScopeId,driverEmail,driverPhone,driverUserId:booking?.driver_user_id||booking?.driverUserId});
 driverEmail=resolved.driverEmail;
 driverPhone=resolved.driverPhone;
 if(!driverEmail&&!driverPhone)return {sms:{status:'skipped'},email:{status:'skipped'}};
 const smsBody=`Nexus Medical Transit: You have been assigned to trip ${reference}${tripDate?` on ${tripDate}`:''}${tripTime?` at ${tripTime}`:''}. Pickup: ${pickup || 'See dispatch'}. Pickup/appointment time: ${pickupTime || 'See dispatch'}. Check-in time: ${checkInTime || 'See dispatch'}. Destination: ${destination || 'See dispatch'}. Vehicle: ${vehicleUnit || 'TBD'}.${driverConfirmedRateText}`;
 const html=`<h2 style="color:#082f49">Trip assigned — ${reference}</h2><p><strong>Driver:</strong> ${driverName}</p><p><strong>Date:</strong> ${tripDate || '—'}</p><p><strong>Time:</strong> ${tripTime || '—'}</p><p><strong>Pickup:</strong> ${pickup || '—'}</p><p><strong>Pickup/appointment time:</strong> ${pickupTime || '—'}</p><p><strong>Check-in time:</strong> ${checkInTime || '—'}</p><p><strong>Destination:</strong> ${destination || '—'}</p><p><strong>Vehicle:</strong> ${vehicleUnit || 'TBD'}</p>${driverConfirmedRateText?`<p><strong>Driver confirmed rate:</strong> $${driverConfirmedRate.toFixed(2)}</p>`:''}<p>Please confirm your availability with dispatch.</p>`;
 const results=await Promise.allSettled([
  driverPhone?sendSms(driverPhone,smsBody):Promise.resolve({status:'skipped-no-driver-phone'}),
  driverEmail?sendEmail(driverEmail,`Trip assigned — ${reference}`,html):Promise.resolve({status:'skipped-no-driver-email'})
 ]);
 return {sms:results[0].status==='fulfilled'?results[0].value:{status:'failed',error:results[0].reason?.message},email:results[1].status==='fulfilled'?results[1].value:{status:'failed',error:results[1].reason?.message}};
}
async function sendTeamsAlert(text,title){return Teams.sendTeamsAlert(text,title);}
function buildBookingTeamsMessage(booking,label='New Trip Booked'){
 const b=booking||{};
 const reference=clean(b.reference||b.bookingReference||'—');
 const patient=clean(b.name||b.passenger_name||b.passengerName||'—');
 const pickup=clean(b.pickup||b.pickup_address||b.pickupAddress||'—');
 const destination=clean(b.destination||b.dropoff||b.dropoff_address||b.dropoffAddress||'—');
 const date=clean(b.date||b.trip_date||b.requested_date||'—');
 const time=clean(b.pickupTime||b.time||b.trip_time||b.requested_time||'—');
 const status=clean(b.status||'');
 const source=clean(b.bookingSource||b.booking_source||'');
 const driver=clean(b.driverName||b.driver_name||'');
 const details=[
  `**${label}** | Ref: ${reference}`,
  `- **Patient:** ${patient}`,
  `- **Pickup:** ${pickup}`,
  `- **Destination:** ${destination}`,
  `- **Date/Time:** ${date} at ${time}`
 ];
 if(status)details.push(`- **Status:** ${status}`);
 if(source)details.push(`- **Source:** ${source}`);
 if(driver)details.push(`- **Driver:** ${driver}`);
 return details.join('\n');
}
async function sendBookingTeamsAlert(booking,title='🚐 New Trip Booked — Admin_NMT',label='New Trip Booked'){
 const message=buildBookingTeamsMessage(booking,label);
 return sendTeamsAlert(message,title);
}

async function ensureBookingAttachmentsTable(){
 await query(`CREATE TABLE IF NOT EXISTS booking_attachments (
  id bigserial PRIMARY KEY,
  booking_reference text NOT NULL REFERENCES bookings(reference) ON DELETE CASCADE,
  broker_request_id bigint REFERENCES broker_requests(id) ON DELETE SET NULL,
  file_name text NOT NULL,
  mime_type text,
  content_base64 text NOT NULL,
  source text NOT NULL DEFAULT 'BROKER_EMAIL',
  created_at timestamptz NOT NULL DEFAULT now()
 )`).catch(()=>{});
 await query(`CREATE INDEX IF NOT EXISTS idx_booking_attachments_booking ON booking_attachments(booking_reference,created_at DESC)`).catch(()=>{});
}
function setupLink(token){
  const base=String(process.env.SITE_URL||process.env.URL||process.env.DEPLOY_PRIME_URL||'https://nexusmt.com').replace(/\/$/,'');
  return `${base}/set-password.html?token=${encodeURIComponent(token)}`;
}
// --- Branded patient notifications (templates approved by Anthony 2026-10-31) ---
// Patient-side sends go to the booking's primary contact plus the alternate
// contact stored on the booking (alternate_email / alternate_phone). Internal
// ops recipients are handled separately by callers so the patient copy never
// carries internal fields (editor name, driver confirmed rate, patient phone).
function contactDigits(value){return String(value||'').replace(/\D/g,'').slice(-10);}
function withoutPatientContacts(recipients,booking,{email=false}={}){
 const patient=email?buildPatientEmailRecipients(booking):buildPatientSmsRecipients(booking);
 const keys=new Set(patient.map(v=>email?String(v).toLowerCase():contactDigits(v)).filter(Boolean));
 return [...new Set((recipients||[]).filter(Boolean))].filter(v=>{const k=email?String(v).toLowerCase():contactDigits(v);return !k||!keys.has(k);});
}
async function sendPatientEmailCopies(booking,content){
 const emails=buildPatientEmailRecipients(booking);
 if(!emails.length)return {status:'skipped'};
 const alternate=alternateEmailOf(booking).toLowerCase();
 const primary=emails.filter(e=>e.toLowerCase()!==alternate);
 // Optional attachments ride along only when the content builder supplied
 // them (today: the confirmation's calendar file). Other patient messages
 // pass no attachments and are unchanged.
 const emailOptions=content.attachments?.length?{attachments:content.attachments}:{};
 const sends=[];
 if(primary.length)sends.push(sendEmail(primary,content.subject,content.html,emailOptions));
 if(alternate&&emails.some(e=>e.toLowerCase()===alternate))sends.push(sendEmail([alternateEmailOf(booking)],content.subject,content.alternateHtml||content.html,emailOptions));
 const results=await Promise.allSettled(sends);
 const sent=results.find(r=>r.status==='fulfilled'&&r.value?.status==='sent');
 if(sent)return sent.value;
 const failed=results.find(r=>r.status==='rejected');
 return failed?{status:'failed',error:failed.reason?.message}:{status:'skipped'};
}
async function sendPatientSmsCopies(booking,text){
 const phones=buildPatientSmsRecipients(booking);
 if(!phones.length)return {status:'skipped',count:0};
 const results=await Promise.allSettled(phones.map(phone=>sendSms(phone,text)));
 const sentCount=results.filter(r=>r.status==='fulfilled'&&r.value?.status==='sent').length;
 const failed=results.find(r=>r.status==='rejected');
 return {status:sentCount?'sent':(failed?'failed':'skipped'),count:phones.length,sent:sentCount,...(failed?{error:failed.reason?.message}:{})};
}
async function sendPatientNotification(booking,content){
 const [sms,email]=await Promise.all([sendPatientSmsCopies(booking,content.sms),sendPatientEmailCopies(booking,content)]);
 return {sms,email};
}
// Price clarity for self-pay bookings: the confirmation states the estimated
// fare and when the payment link arrives. Facility-billed and broker-billed
// bookings never carry a patient fare line — their payer relationship is with
// the facility/broker. Returns '' when no line applies.
function confirmationPaymentLine(b){
 const fare=Number(b?.estimatedFare??b?.estimated_fare??0);
 if(!(fare>0))return '';
 const payer=clean(b?.payerType??b?.payer_type).toUpperCase();
 const source=clean(b?.bookingSource??b?.booking_source).toUpperCase();
 if(payer&&payer!=='SELF_PAY')return '';
 if(source==='FACILITY'||source==='BROKER'||b?.facilityId||b?.facility_id)return '';
 return `Estimated fare $${fare.toFixed(2)} — a secure payment link will be sent to you 60 to 30 minutes before pickup.`;
}
// Build the full patient confirmation payload (primary + alternate copy plus
// the calendar attachment) exactly as the booking-created send uses it, so a
// staff resend delivers the identical message.
function buildPatientConfirmation(b){
 const pickupLine=b.pickupTime||b.time;
 const v=PatientNotify.view({...b,pickupTime:pickupLine});
 const paymentLine=confirmationPaymentLine(b);
 const options=paymentLine?{paymentLine}:{};
 const content=PatientNotify.confirmationContent(v,options);
 const alternate=PatientNotify.confirmationContent(v,{...options,forAlternate:true});
 const attachment=PatientNotify.tripCalendarAttachment({...b,pickupTime:pickupLine});
 return {...content,alternateHtml:alternate.html,...(attachment?{attachments:[attachment]}:{})};
}
// New patient message (approved draft §4.5): thank-you + rebook after a
// completed trip. The review ask renders only when a review link is
// configured (NEXUS_REVIEW_LINK) — no Google Business Profile exists yet, so
// by default the message launches without it. Conservative suppression: it
// never goes to facility- or broker-booked passengers (their payer
// relationship is with the facility/broker) or mock trips, and it sends at
// most once per booking (tracked in notification_status, the same pattern
// ride-reminders.cjs uses).
async function notifyPatientTripCompleted(row){
 try{
  if(!row)return {status:'skipped'};
  const source=clean(row.booking_source).toUpperCase(),payer=clean(row.payer_type).toUpperCase();
  if(source==='MOCK'||clean(row.status).toUpperCase()==='MOCK')return {status:'skipped-mock'};
  if(source==='FACILITY'||source==='BROKER'||payer==='FACILITY')return {status:'skipped-facility-or-broker'};
  let priorStatus=row.notification_status;
  if(typeof priorStatus==='string'){try{priorStatus=JSON.parse(priorStatus);}catch{priorStatus=null;}}
  if(priorStatus?.patientCompleted?.sentAt)return {status:'skipped-already-sent'};
  const mapped=mapBooking(row);
  const v=PatientNotify.view(mapped);
  const reviewLink=clean(process.env.NEXUS_REVIEW_LINK||'');
  const content=PatientNotify.completedContent(v,{reviewLink});
  const alternate=PatientNotify.completedContent(v,{reviewLink},{forAlternate:true});
  const result=await sendPatientNotification(mapped,{...content,alternateHtml:alternate.html});
  await query(`UPDATE bookings SET notification_status=COALESCE(notification_status,'{}')::jsonb || $2::jsonb,updated_at=now() WHERE reference=$1`,[row.reference,JSON.stringify({patientCompleted:{sentAt:new Date().toISOString(),sms:result.sms?.status||'unknown',email:result.email?.status||'unknown',reviewAsk:Boolean(reviewLink)}})]).catch(()=>{});
  return {status:'sent',...result};
 }catch(err){console.error('[PATIENT_COMPLETED_NOTIFY]',err.message);return {status:'failed',error:err.message};}
}

async function notifyBooking(b){
 const driverLine=b.driverName?`\nDriver: ${b.driverName}`:'';
 const pickupLine=b.pickupTime||b.time;
 // Patient copy: branded confirmation (approved draft §4.1) to the primary
 // contact plus the alternate contact on the booking.
 const patient=await sendPatientNotification(b,buildPatientConfirmation(b));
 // Internal copy: ops recipients keep the previous operational format.
 const text=`Nexus Medical Transit: Your trip ${b.reference} is confirmed for ${b.date} at ${pickupLine}.${driverLine} Questions? Call (888) 760-4990. Msg & data rates may apply. Reply HELP for help or STOP to opt out.`;
 const html=`<h2 style="color:#082f49">Trip Confirmed — ${b.reference}</h2><table style="width:100%;border-collapse:collapse;margin:16px 0">${b.driverName?`<tr><td style="padding:8px;font-weight:600;color:#62758a">Driver</td><td style="padding:8px"><strong>${b.driverName}</strong></td></tr>`:''}<tr style="background:#f3f8fb"><td style="padding:8px;font-weight:600;color:#62758a">Pickup Time</td><td style="padding:8px"><strong>${pickupLine}</strong></td></tr><tr><td style="padding:8px;font-weight:600;color:#62758a">Date</td><td style="padding:8px">${b.date}</td></tr><tr style="background:#f3f8fb"><td style="padding:8px;font-weight:600;color:#62758a">Pickup</td><td style="padding:8px">${b.pickup}</td></tr><tr><td style="padding:8px;font-weight:600;color:#62758a">Destination</td><td style="padding:8px">${b.destination}</td></tr><tr style="background:#f3f8fb"><td style="padding:8px;font-weight:600;color:#62758a">Service</td><td style="padding:8px">${b.service||'—'}</td></tr></table><p>Questions? Call <strong>(888) 760-4990</strong></p>`;
 const recipients=await resolveBookingIntakeRecipients(b);
 const smsRecipients=withoutPatientContacts(recipients.sms,b);
 const emailRecipients=withoutPatientContacts(recipients.email,b,{email:true});
 const results=await Promise.allSettled([Promise.all(smsRecipients.map(phone=>sendSms(phone,text))).then(()=>({status:'sent'})),emailRecipients.length?sendEmail(emailRecipients,`Trip confirmed — ${b.reference}`,html):Promise.resolve({status:'skipped'}),sendBookingTeamsAlert({...b,pickupTime:pickupLine},'🚐 New Trip Booked — Admin_NMT','New Trip Booked')]);
 const internalSms=results[0].status==='fulfilled'?results[0].value:{status:'failed',error:results[0].reason?.message};
 const internalEmail=results[1].status==='fulfilled'?results[1].value:{status:'failed',error:results[1].reason?.message};
 return {sms:{status:patient.sms.status==='sent'||internalSms.status==='sent'?'sent':internalSms.status,patient:patient.sms,internal:internalSms},email:{status:patient.email.status==='sent'||internalEmail.status==='sent'?'sent':internalEmail.status,patient:patient.email,internal:internalEmail},teams:results[2].status==='fulfilled'?results[2].value:{status:'failed',error:results[2].reason?.message}};
}
async function sendInvoice(b){
 const fare=Number(b.estimatedFare||b.estimated_fare||0);
 const fareText=fare>0?` Estimated fare: $${fare.toFixed(2)}.`:'';
 const pickupLine=clean(b.pickupTime||b.time);
 const text=`Nexus Medical Transit: Booking ${b.reference} created for ${b.date} at ${pickupLine}.${fareText} An invoice will follow. Questions? Call (888) 760-4990.`;
 const html=`<h2>Nexus Medical Transit Invoice</h2><p>Reference: <strong>${b.reference}</strong></p><p>${b.pickup} → ${b.destination}</p><p>${b.date} at ${pickupLine}</p>${fare>0?`<p>Estimated fare: <strong>$${fare.toFixed(2)}</strong></p>`:''}<p>Payment may be made by ACH, card, check, or wire. Contact billing@nexusmt.com or call (888) 760-4990.</p>`;
 const smsRecipients=buildSmsRecipients(b.phone||b.phone);
 const emailRecipients=buildEmailRecipients(b.email);
 const results=await Promise.allSettled([Promise.all(smsRecipients.map(phone=>sendSms(phone,text))).then(()=>({status:'sent'})),sendEmail(emailRecipients,`Invoice — Nexus booking ${b.reference}`,html)]);
 return {sms:results[0].status==='fulfilled'?results[0].value:{status:'failed',error:results[0].reason?.message},email:results[1].status==='fulfilled'?results[1].value:{status:'failed',error:results[1].reason?.message}};
}

async function resolveBookingIntakeRecipients(b){
 const ops=await query("SELECT email,phone FROM users WHERE role IN ('ADMIN','DISPATCHER') AND active=true").catch(()=>({rows:[]}));
 const opsEmails=(ops.rows||[]).map(row=>clean(row.email)).filter(Boolean);
 const opsPhones=(ops.rows||[]).map(row=>clean(row.phone)).filter(Boolean);
 if(clean(process.env.COMPANY_EMAIL))opsEmails.push(clean(process.env.COMPANY_EMAIL));
 if(clean(process.env.NEXUS_ADMIN_EMAIL))opsEmails.push(clean(process.env.NEXUS_ADMIN_EMAIL));
 return {
  email:[...new Set(buildEmailRecipients([b.email,...opsEmails]).filter(Boolean))],
  sms:[...new Set(buildSmsRecipients([b.phone,...opsPhones]).filter(Boolean))]
 };
}

async function notifyBookingPending(b,{subject,statusText,detail}){
 const pickupLine=clean(b.pickupTime||b.time);
 // Patient copy: branded pending variant (approved draft §4.1).
 const patientSubject=subject.startsWith('Deposit required')?`Booking received — awaiting payment — ${b.reference} | Nexus Medical Transit`:subject.startsWith('Booking pending approval')?`Booking received — pending approval — ${b.reference} | Nexus Medical Transit`:`Booking received — ${b.reference} | Nexus Medical Transit`;
 const v=PatientNotify.view({...b,pickupTime:pickupLine});
 const content=PatientNotify.pendingContent(v,{subject:patientSubject,statusText,detail});
 const alternate=PatientNotify.pendingContent(v,{subject:patientSubject,statusText,detail},{forAlternate:true});
 const patient=await sendPatientNotification(b,{...content,alternateHtml:alternate.html});
 // Internal copy: ops recipients keep the previous operational format.
 const recipients=await resolveBookingIntakeRecipients(b);
 const smsRecipients=withoutPatientContacts(recipients.sms,b);
 const emailRecipients=withoutPatientContacts(recipients.email,b,{email:true});
 const sms=`Nexus Medical Transit: Booking ${b.reference} ${statusText}. ${detail} Questions? Call (888) 760-4990.`;
 const html=`<h2>Booking ${statusText} — ${b.reference}</h2><p>${detail}</p><p><strong>Passenger:</strong> ${b.name||'—'}</p><p><strong>Date/time:</strong> ${b.date||'—'} at ${pickupLine||'—'}</p><p><strong>Route:</strong> ${b.pickup||'—'} → ${b.destination||'—'}</p><p><strong>Service:</strong> ${b.service||'—'}</p>`;
 const results=await Promise.allSettled([Promise.all(smsRecipients.map(phone=>sendSms(phone,sms))),emailRecipients.length?sendEmail(emailRecipients,subject,html):Promise.resolve({status:'skipped'})]);
 const internalSms=results[0].status==='fulfilled'?{status:'sent'}:{status:'failed',error:results[0].reason?.message};
 const internalEmail=results[1].status==='fulfilled'?results[1].value:{status:'failed',error:results[1].reason?.message};
 return {sms:{status:patient.sms.status==='sent'||internalSms.status==='sent'?'sent':internalSms.status,patient:patient.sms,internal:internalSms},email:{status:patient.email.status==='sent'||internalEmail.status==='sent'?'sent':internalEmail.status,patient:patient.email,internal:internalEmail}};
}

function paymentTripConfirmationContent(row,{paymentMode='full',amountPaid=0,balanceDue=0}={}){
 const b=mapBooking(row);
 const isDeposit=paymentMode==='deposit'||clean(b.paymentStatus).toUpperCase()==='DEPOSIT_PAID';
 const pickupTime=clean(b.pickupTime||b.time)||'To be confirmed';
 const appointmentTime=clean(b.submittedAppointmentTime||b.appointmentTime||'');
 const paid=Number(amountPaid||0),remaining=Math.max(0,Number(balanceDue||0));
 const paymentLine=isDeposit?`Deposit paid: $${paid.toFixed(2)}. Remaining balance: $${remaining.toFixed(2)}.`:`Payment complete: $${paid.toFixed(2)} paid in full.`;
 const returnLine=clean(b.tripType).toUpperCase()==='ROUND_TRIP'?` Return trip: ${b.returnTripDate||b.date||'TBD'} at ${b.returnTripTime||'TBD'}.`:'';
 const sms=`Nexus Medical Transit: ${paymentLine} Trip ${b.reference}: ${b.date||'TBD'} at ${pickupTime}. Pickup: ${b.pickup||'TBD'}. Destination: ${b.destination||'TBD'}. Service: ${b.service||'TBD'}.${appointmentTime?` Appointment time: ${appointmentTime}.`:''}${returnLine} Questions? Call (888) 639-5766. Reply STOP to opt out.`;
 const esc=value=>clean(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
 const rows=[
  ['Booking reference',b.reference],['Passenger',b.name],['Payment status',isDeposit?'Deposit received':'Paid in full'],
  ['Amount paid',`$${paid.toFixed(2)}`],...(isDeposit?[['Remaining balance',`$${remaining.toFixed(2)}`]]:[]),
  ['Trip date',b.date],['Pickup time',pickupTime],...(appointmentTime?[['Appointment time',appointmentTime]]:[]),
  ['Pickup',b.pickup],['Destination',b.destination],['Service',b.service],['Trip type',clean(b.tripType).replaceAll('_',' ')||'ONE WAY'],
  ...(clean(b.tripType).toUpperCase()==='ROUND_TRIP'?[['Return date',b.returnTripDate||b.date],['Return time',b.returnTripTime||'TBD']]:[])
 ];
 const v=PatientNotify.view(b);
 const tableHtml=`<table style="width:100%;border-collapse:collapse;margin:16px 0">${rows.map(([label,value],index)=>`<tr${index%2===0?' style="background:#f3f8fb"':''}><td style="padding:8px;font-weight:600;color:#62758a;vertical-align:top">${esc(label)}</td><td style="padding:8px">${esc(value||'—')}</td></tr>`).join('')}</table>`;
 const inner=`<p>Hi ${esc(v.firstName||'there')},</p>${options.forAlternate?`<p>You're listed as an alternate contact for ${esc(b.name||'a patient')}'s ride with Nexus Medical Transit, so we're keeping you in the loop.</p>`:''}<h2 style="color:#082f49">${isDeposit?'Deposit received':'Payment complete'} — ${esc(b.reference)}</h2><p>Your payment has been confirmed and your ride is reserved.</p>${tableHtml}<p>Please keep this message as your payment receipt and trip confirmation.</p><p>Need to change or cancel? Call <strong>(888) 639-5766</strong>.</p>`;
 const html=PatientNotify.emailShell(v,inner);
 return {sms,html,subject:`${isDeposit?'Deposit received — trip confirmed':'Payment receipt and trip confirmation'} — ${b.reference} | Nexus Medical Transit`};
}

async function sendPaymentTripConfirmation(row,options={}){
 const content=paymentTripConfirmationContent(row,options);
 const alternateContent=paymentTripConfirmationContent(row,{...options,forAlternate:true});
 // Patient-side recipients saved on the booking (primary + alternate) only —
 // this message intentionally has no internal copies.
 const smsRecipients=buildPatientSmsRecipients(row),emailRecipients=buildPatientEmailRecipients(row);
 const results=await Promise.allSettled([
  smsRecipients.length?Promise.all(smsRecipients.map(phone=>sendSms(phone,content.sms))):Promise.resolve([]),
  emailRecipients.length?sendPatientEmailCopies(row,{...content,alternateHtml:alternateContent.html}):Promise.resolve({status:'skipped'})
 ]);
 const smsValue=results[0].status==='fulfilled'?results[0].value:null;
 const smsStatuses=Array.isArray(smsValue)?smsValue.map(value=>clean(value?.status)||'accepted'):[];
 const smsStatus=results[0].status==='rejected'?'failed':!smsRecipients.length?'skipped':smsStatuses.some(status=>status==='sent'||status==='accepted')?'sent':smsStatuses.every(status=>status.startsWith('skipped'))?'skipped':'failed';
 return {sms:{status:smsStatus,count:smsRecipients.length},email:results[1].status==='rejected'?{status:'failed'}:results[1].value};
}

async function issueFacilityCompletionInvoice(row){
 if(clean(row.booking_source).toUpperCase()!=='FACILITY'||clean(row.payer_type).toUpperCase()!=='FACILITY'||row.facility_invoice_sent_at)return null;
 const fare=Number(row.estimated_fare||0),facilityCode=clean(row.facility_id)||null;
 const managers=facilityCode?await query("SELECT email FROM users WHERE role='FACILITY' AND active=true AND (scope_id=$1 OR id IN (SELECT user_id FROM user_facilities WHERE facility_code=$1))",[facilityCode]).catch(()=>({rows:[]})):{rows:[]};
 const recipients=[...new Set(managers.rows.map(x=>clean(x.email)).filter(Boolean))];
 if(!recipients.length&&clean(row.email))recipients.push(clean(row.email));
 const invoiceNumber=`INV-${new Date().toISOString().slice(0,10).replaceAll('-','')}-${clean(row.reference).replace(/^NMT-/,'')}`;
 const lineItems=[{description:`Completed ${clean(row.service)||'medical transportation'} trip`,quantity:1,amount:fare,tripDate:row.trip_date,pickup:row.pickup,destination:row.destination}];
 await query(`INSERT INTO invoices(invoice_number,booking_reference,facility_code,amount,status,due_date,recipient_email,line_items,sent_at) VALUES($1,$2,$3,$4,'SENT',CURRENT_DATE+30,$5,$6::jsonb,now()) ON CONFLICT(invoice_number) DO NOTHING`,[invoiceNumber,row.reference,facilityCode,fare,recipients.join(','),JSON.stringify(lineItems)]);
 const result=await sendInvoice({...mapBooking(row),email:recipients,estimatedFare:fare});
 await query("UPDATE bookings SET payment_status='INVOICED',facility_invoice_sent_at=now(),updated_at=now() WHERE reference=$1",[row.reference]);
 await audit('BOOKING',row.reference,'FACILITY_INVOICE_SENT',{invoiceNumber,facilityCode,amount:fare,recipients});
 return result;
}

async function sendDriverReferralIncentiveAlert(b,driverEmail){
 const adminEmail='admin@nexusmt.com';
 const referralDriver=clean(driverEmail||b.requestedByUser||'');
 const html=`<h2>Driver Referral Incentive</h2><p>A driver-created booking qualifies for a $10 referral incentive.</p><p><strong>Booking:</strong> ${b.reference}</p><p><strong>Driver:</strong> ${referralDriver||'Unknown'}</p><p><strong>Patient:</strong> ${b.name||'—'} (${b.phone||'—'})</p><p><strong>Trip:</strong> ${b.date||'—'} at ${b.pickupTime||b.time||'—'}</p><p><strong>Route:</strong> ${b.pickup||'—'} → ${b.destination||'—'}</p><p>Please follow up for payout processing.</p>`;
 const subject=`Driver referral incentive: $10 for ${b.reference}`;
 const result=await Promise.allSettled([sendEmail([adminEmail],subject,html)]);
 return {email:result[0].status==='fulfilled'?result[0].value:{status:'failed',error:result[0].reason?.message}};
}
async function sendBalanceDueReminder(b,balanceDue){
 const base=siteBase();
 const payLink=`${base}/booking-app.html?payBalance=1&bookingReference=${encodeURIComponent(b.reference)}`;
 const dueText=balanceDue>0?` Remaining balance: $${Number(balanceDue).toFixed(2)}.`:'';
 const text=`Nexus Medical Transit: Your driver is on the way for booking ${b.reference}.${dueText} Complete payment before pickup: ${payLink}`;
 const html=`<h2>Complete your payment — booking ${b.reference}</h2><p>Your driver is en route.${dueText}</p><p><a href="${payLink}">Pay remaining balance now</a></p><p>Questions? Call (888) 760-4990.</p>`;
 const smsRecipients=buildSmsRecipients(b.phone);
 const emailRecipients=buildEmailRecipients(b.email);
 await Promise.allSettled([Promise.all(smsRecipients.map(phone=>sendSms(phone,text))).then(()=>({status:'sent'})),sendEmail(emailRecipients,`Balance due — ${b.reference}`,html)]);
}

async function sendTripStakeholderUpdate(beforeRow,afterRow,actor,editNote='',options={}){
 try{
  const before=mapBooking(beforeRow||{});
  const after=mapBooking(afterRow||{});
  const reference=clean(after.reference||before.reference||'');
  if(!reference)return {status:'skipped'};

  const actorLabel=clean(actor?.display_name||actor?.email||actor?.role||'Dispatch');
  const changeParts=[];
  if(clean(before.status)!==clean(after.status))changeParts.push(`Status: ${after.statusLabel||after.status}`);
  if(clean(before.date)!==clean(after.date)||clean(before.time)!==clean(after.time))changeParts.push(`Schedule: ${after.date||'—'} ${after.time||'—'}`);
  if(clean(before.pickupTime)!==clean(after.pickupTime))changeParts.push(`Pickup time: ${after.pickupTime||'—'}`);
  if(clean(before.submittedAppointmentTime)!==clean(after.submittedAppointmentTime))changeParts.push(`Pickup/appointment time: ${after.submittedAppointmentTime||'—'}`);
  if(clean(before.checkInTime)!==clean(after.checkInTime))changeParts.push(`Check-in time: ${after.checkInTime||'—'}`);
  if(clean(before.driverName)!==clean(after.driverName))changeParts.push(`Driver: ${after.driverName||'Unassigned'}`);
  if(clean(before.vehicleUnit)!==clean(after.vehicleUnit))changeParts.push(`Vehicle: ${after.vehicleUnit||'Unassigned'}`);
  if(clean(before.pickup)!==clean(after.pickup)||clean(before.destination)!==clean(after.destination))changeParts.push('Route updated');
  if(clean(before.service)!==clean(after.service))changeParts.push(`Service: ${after.service||'—'}`);
  if(clean(before.name)!==clean(after.name)||clean(before.phone)!==clean(after.phone)||clean(before.email)!==clean(after.email))changeParts.push('Patient contact updated');
  if(clean(before.notes)!==clean(after.notes))changeParts.push('Trip notes updated');
  if(clean(before.submitterEntity)!==clean(after.submitterEntity)||clean(before.bookingSource)!==clean(after.bookingSource))changeParts.push('Submitter/payment owner updated');
  const beforeDriverConfirmedRate=Number(before.brokerAcceptedRate);
  const afterDriverConfirmedRate=Number(after.brokerAcceptedRate);
  const hasDriverConfirmedRate=Number.isFinite(afterDriverConfirmedRate)&&afterDriverConfirmedRate>0;
  if(clean(before.brokerCompanyName)!==clean(after.brokerCompanyName)||String(before.brokerAcceptedRate??'')!==String(after.brokerAcceptedRate??''))changeParts.push('Driver confirmed rate or broker terms updated');
  const isNowScheduled=clean(before.status)!==clean(after.status)&&String(after.status||'').toUpperCase()==='SCHEDULED';
  if(isNowScheduled&&hasDriverConfirmedRate)changeParts.push(`Driver confirmed rate: $${afterDriverConfirmedRate.toFixed(2)}`);
  if(!changeParts.length&&editNote)changeParts.push('Trip details updated');
  if(!changeParts.length)return {status:'skipped-no-diff'};

  let driverEmail=clean(afterRow?.driver_email||'');
  let driverPhone=clean(afterRow?.driver_phone||'');
  const resolvedDriver=await resolveDriverContacts({
   driverUserId:afterRow?.driver_user_id,
   driverName:after.driverName,
   driverScopeId:after.driverScopeId,
   driverEmail,
   driverPhone
  });
  driverEmail=resolvedDriver.driverEmail;
  driverPhone=resolvedDriver.driverPhone;

  const facilityEmails=[];
  if(clean(after.facilityId)){
   const facilityUsers=await query(`SELECT email FROM users WHERE role='FACILITY' AND active=true AND (scope_id=$1 OR id IN (SELECT user_id FROM user_facilities WHERE facility_code=$1))`,[after.facilityId]).catch(()=>({rows:[]}));
   for(const row of facilityUsers.rows||[])if(clean(row.email))facilityEmails.push(clean(row.email));
  }

  const adminEmails=[];
  const opsUsers=await query(`SELECT email FROM users WHERE role IN ('ADMIN','DISPATCHER','BILLING') AND active=true`).catch(()=>({rows:[]}));
  for(const row of opsUsers.rows||[])if(clean(row.email))adminEmails.push(clean(row.email));
  if(clean(process.env.COMPANY_EMAIL))adminEmails.push(clean(process.env.COMPANY_EMAIL));
  adminEmails.push('admin@nexusmt.com');

  const caretakers=await require('./_shared/caretaker-access.cjs').alertRecipients(reference).catch(error=>{console.error('[CARETAKER_ALERTS]',error.message);return []});
  // Internal recipients keep the detailed copy below; the patient's own
  // contacts are excluded here and receive the branded patient copy instead.
  const smsTargets=new Set([...withoutPatientContacts(buildSmsRecipients(after.phone),after),...(driverPhone?[driverPhone]:[]),...caretakers.map(row=>row.phone).filter(Boolean)]);
  const emailTargets=new Set([
   ...withoutPatientContacts(buildEmailRecipients(after.email),after,{email:true}),
   ...(driverEmail?[driverEmail]:[]),
   ...facilityEmails,
   ...caretakers.map(row=>row.email).filter(Boolean),
   ...adminEmails
  ].filter(Boolean));

  const summary=changeParts.join(' | ');
  const note=clean(editNote);
  const pickupTime=clean(after.pickupTime||after.submittedAppointmentTime||after.appointmentTime||after.time||'');
  const checkInTime=clean(after.checkInTime||'');
  const smsText=`Nexus update for trip ${reference}: ${summary}. Updated by ${actorLabel}.${note?` Note: ${note}`:''}`;
  const html=`<h2>Trip updated — ${reference}</h2><p><strong>Updated by:</strong> ${actorLabel}</p><p><strong>Summary:</strong> ${summary}</p>${note?`<p><strong>Note:</strong> ${note}</p>`:''}<p><strong>Patient:</strong> ${after.name||'—'} (${after.phone||'—'})</p><p><strong>Schedule:</strong> ${after.date||'—'} at ${after.time||'—'}</p><p><strong>Pickup/appointment time:</strong> ${pickupTime||'—'}</p><p><strong>Check-in time:</strong> ${checkInTime||'—'}</p><p><strong>Route:</strong> ${after.pickup||'—'} → ${after.destination||'—'}</p><p><strong>Driver:</strong> ${after.driverName||'Unassigned'} | <strong>Vehicle:</strong> ${after.vehicleUnit||'Unassigned'}</p>${hasDriverConfirmedRate?`<p><strong>Driver confirmed rate:</strong> $${afterDriverConfirmedRate.toFixed(2)}</p>`:''}<p><strong>Status:</strong> ${after.statusLabel||after.status||'—'}</p>`;

  const smsList=Array.from(smsTargets);
  const emailList=Array.from(emailTargets);
  const smsPerTarget=await Promise.allSettled(smsList.map((phone)=>sendSms(phone,smsText)));
  const smsSentCount=smsPerTarget.filter((item)=>item.status==='fulfilled'&&item.value?.status==='sent').length;
  const smsFailed=smsPerTarget.find((item)=>item.status==='rejected');
  const smsStatus=smsSentCount>0?'sent':(smsFailed?'failed':'skipped');
  const smsResult=smsFailed
    ? {status:'failed',error:smsFailed.reason?.message,sent:smsSentCount,total:smsList.length}
    : {status:smsStatus,sent:smsSentCount,total:smsList.length};

  let emailResult;
  try{
   emailResult=await sendEmail(emailList,`Trip update — ${reference}`,html);
  }catch(err){
   emailResult={status:'failed',error:err?.message||'Email send failed'};
  }
  // Patient copy: branded and plain-language, with internal fields (editor
  // name, driver confirmed rate, the patient's own phone) left out. Callers
  // that send their own dedicated patient message (the cancel and reschedule
  // routes) pass {patientCopy:false} so the patient is not notified twice.
  let patientResult={status:'skipped'};
  if(options.patientCopy!==false){
   const decision=PatientNotify.patientChangeSummary(before,after);
   if(decision.kind==='completed'){
    patientResult=await notifyPatientTripCompleted(afterRow);
   }else{
    let part=decision.parts[0];
    if(part?.kind==='driver-assigned'&&options.patientDriverAssigned===false)part=decision.parts.find(p=>p.kind!=='driver-assigned');
    if(part){
     const v=PatientNotify.view(after);
     const builder=part.kind==='driver-assigned'?PatientNotify.driverAssignedContent:part.kind==='enroute'?PatientNotify.enRouteContent:null;
     const content=builder?builder(v):PatientNotify.statusUpdateContent(v,{summary:part.summary});
     const alternate=builder?builder(v,{forAlternate:true}):PatientNotify.statusUpdateContent(v,{summary:part.summary},{forAlternate:true});
     patientResult=await sendPatientNotification(after,{...content,alternateHtml:alternate.html});
    }
   }
  }
  const patientSmsSent=Number(patientResult.sms?.sent||0);
  const patientEmailSent=patientResult.email?.status==='sent'?buildPatientEmailRecipients(after).length:0;
  const totalSmsSent=smsSentCount+patientSmsSent;
  const totalEmailSent=emailSentCount+patientEmailSent;
  const anySent=totalSmsSent>0||totalEmailSent>0;
  const effectiveStatus=anySent?'sent':'skipped';

  return {
   status:effectiveStatus,
   sms:smsResult,
   email:emailResult,
   patient:patientResult,
   recipients:anySent?{sms:totalSmsSent,email:totalEmailSent}:undefined,
   targets:{sms:smsList.length+buildPatientSmsRecipients(after).length,email:emailList.length+buildPatientEmailRecipients(after).length}
  };
 }catch(error){
  console.error('[TRIP_UPDATE_NOTIFY]',error.message);
  return {status:'failed',error:error.message};
 }
}
function verifyStripeWebhookSignature(rawBody,signature){
 if(!envEnabled('STRIPE_WEBHOOK_SECRET'))throw Object.assign(new Error('Stripe webhook secret not configured'),{statusCode:500});
 const secret=process.env.STRIPE_WEBHOOK_SECRET;
 const parts={};
 for(const part of String(signature||'').split(',')){
  const eqIdx=part.indexOf('=');if(eqIdx<0)continue;
  const k=part.slice(0,eqIdx),v=part.slice(eqIdx+1);
  parts[k]=v;
 }
 const ts=parts['t'],sig=parts['v1'];
 if(!ts||!sig)throw Object.assign(new Error('Invalid Stripe signature format'),{statusCode:400});
 const now=Math.floor(Date.now()/1000);
 if(Math.abs(now-Number(ts))>300)throw Object.assign(new Error('Stripe webhook timestamp expired'),{statusCode:400});
 const hmac=crypto.createHmac('sha256',secret).update(`${ts}.${rawBody}`).digest('hex');
 if(hmac!==sig)throw Object.assign(new Error('Invalid Stripe webhook signature'),{statusCode:400});
 return JSON.parse(rawBody);
}
async function createStripeIntent(amountCents,metadata){
 if(!envEnabled('STRIPE_SECRET_KEY'))throw Object.assign(new Error('Stripe is not configured'),{statusCode:503});
 const form=new URLSearchParams();form.set('amount',String(amountCents));form.set('currency','usd');form.set('automatic_payment_methods[enabled]','true');
 for(const [k,v] of Object.entries(metadata||{}))if(v!=null)form.set(`metadata[${k}]`,String(v).slice(0,500));
 const r=await fetch('https://api.stripe.com/v1/payment_intents',{method:'POST',headers:{authorization:`Bearer ${process.env.STRIPE_SECRET_KEY}`,'content-type':'application/x-www-form-urlencoded','idempotency-key':metadata?.bookingReference||crypto.randomUUID()},body:form});
 const data=await r.json().catch(()=>({}));if(!r.ok)throw Object.assign(new Error(data.error?.message||'Stripe request failed'),{statusCode:502});return data;
}
function siteBase(){
 const previewBase=process.env.DEPLOY_PRIME_URL||process.env.DEPLOY_URL;
 return String((isTestMode()&&previewBase)||process.env.SITE_URL||process.env.URL||previewBase||'https://nexusmt.com').replace(/\/$/,'');
}
function xmlEscape(value){
 return String(value??'')
  .replaceAll('&','&amp;')
  .replaceAll('<','&lt;')
  .replaceAll('>','&gt;')
  .replaceAll('"','&quot;')
  .replaceAll("'",'&apos;');
}
function xmlResponse(statusCode,body){
 return {
  statusCode,
  headers:{
   'content-type':'text/xml; charset=utf-8',
   'cache-control':'no-store',
   'x-content-type-options':'nosniff'
  },
  body
 };
}
function parseWebhookBody(event){
 const headers=event?.headers||{};
 const contentType=String(headers['content-type']||headers['Content-Type']||'').toLowerCase();
 const raw=event?.isBase64Encoded?Buffer.from(String(event.body||''),'base64').toString('utf8'):String(event?.body||'');
 if(contentType.includes('application/x-www-form-urlencoded'))return Object.fromEntries(new URLSearchParams(raw));
 if(contentType.includes('application/json')){
  try{return raw?JSON.parse(raw):{};}catch{return {};}
 }
 if(raw.includes('=')&&raw.includes('&'))return Object.fromEntries(new URLSearchParams(raw));
 try{return raw?JSON.parse(raw):{};}catch{return {};}
}
function parseHmToMinutes(value,fallbackMinutes){
 const text=clean(value);
 if(!text)return fallbackMinutes;
 const match=text.match(/^(\d{1,2}):(\d{2})$/);
 if(!match)return fallbackMinutes;
 const h=Number(match[1]);
 const m=Number(match[2]);
 if(!Number.isFinite(h)||!Number.isFinite(m)||h<0||h>23||m<0||m>59)return fallbackMinutes;
 return h*60+m;
}
function parseBoundedInt(value,fallback,min,max){
 const n=Number(value);
 if(!Number.isFinite(n))return fallback;
 const rounded=Math.round(n);
 if(rounded<min||rounded>max)return fallback;
 return rounded;
}
function nowInTimeZone(tz){
 const parts=new Intl.DateTimeFormat('en-US',{
  timeZone:tz,
  weekday:'short',
  hour:'2-digit',
  minute:'2-digit',
  hour12:false
 }).formatToParts(new Date());
 const out={weekday:'Mon',hour:0,minute:0};
 for(const part of parts){
  if(part.type==='weekday')out.weekday=part.value;
  if(part.type==='hour')out.hour=Number(part.value);
  if(part.type==='minute')out.minute=Number(part.value);
 }
 return out;
}
function isBusinessHoursOpen(config){
 const weekdayMap={Mon:1,Tue:2,Wed:3,Thu:4,Fri:5,Sat:6,Sun:7};
 const tz=config.businessHoursTz;
 const now=nowInTimeZone(tz);
 const weekday=weekdayMap[now.weekday]||1;
 if(!config.businessDays.has(weekday))return false;
 const minutes=(now.hour*60)+now.minute;
 return minutes>=config.businessStartMinutes&&minutes<=config.businessEndMinutes;
}
const VOICE_STRINGS={
 "Please tell me what you need, or press 1 for dispatch.": {
  "fr": "Dites-moi ce dont vous avez besoin, ou appuyez sur le 1 pour la répartition.",
  "es": "Por favor dígame qué necesita, o presione 1 para despacho."
 },
 "Sorry, I did not catch that. Please take your time and say your request after the tone.": {
  "fr": "Désolé, je n'ai pas bien compris. Prenez votre temps et dites votre demande après le signal sonore.",
  "es": "Lo siento, no entendí. Tómese su tiempo y diga su solicitud después del tono."
 },
 "You can say dispatch, representative, or human at any time.": {
  "fr": "Vous pouvez dire « dispatch », « representative » ou « human » à tout moment.",
  "es": "Puede decir « dispatch », « representative » o « human » en cualquier momento."
 },
 "You can say dispatch, booking help, or service hours.": {
  "fr": "Vous pouvez dire « dispatch », « booking help » ou « service hours ».",
  "es": "Puede decir « dispatch », « booking help » o « service hours »."
 },
 "Or use the keypad. Press 1 for dispatch. Press 2 for transportation request help. Press 3 for service areas and business hours. Press 4 for ambulance services.": {
  "fr": "Ou utilisez le clavier. Appuyez sur le 1 pour la répartition. Appuyez sur le 2 pour l'aide aux demandes de transport. Appuyez sur le 3 pour les zones de service et les heures d'ouverture. Appuyez sur le 4 pour les services d'ambulance.",
  "es": "O use el teclado. Presione 1 para despacho. Presione 2 para ayuda con solicitudes de transporte. Presione 3 para áreas de servicio y horario de atención. Presione 4 para servicios de ambulancia."
 },
 "Press 1 for dispatch. Press 2 for booking help. Press 3 for service areas and business hours. Press 4 for ambulance services.": {
  "fr": "Appuyez sur le 1 pour la répartition. Appuyez sur le 2 pour l'aide à la réservation. Appuyez sur le 3 pour les zones de service et les heures d'ouverture. Appuyez sur le 4 pour les services d'ambulance.",
  "es": "Presione 1 para despacho. Presione 2 para ayuda con reservas. Presione 3 para áreas de servicio y horario de atención. Presione 4 para servicios de ambulancia."
 },
 "Please tell me what you need, or press 1 to speak with someone.": {
  "fr": "Dites-moi ce qu'il vous faut, ou appuyez sur le 1 pour parler à quelqu'un.",
  "es": "Dígame qué necesita, o presione 1 para hablar con alguien."
 },
 "If you would like to speak with someone, just say so, or press 1 at any time.": {
  "fr": "Si vous souhaitez parler à quelqu'un, dites-le, ou appuyez sur le 1 à tout moment.",
  "es": "Si desea hablar con alguien, solo dígalo, o presione 1 en cualquier momento."
 },
 "If you would like to speak with someone, say so or press 1. You can also say booking help or service hours.": {
  "fr": "Si vous souhaitez parler à quelqu'un, dites-le ou appuyez sur le 1. Vous pouvez aussi dire aide à la réservation ou heures de service.",
  "es": "Si desea hablar con alguien, dígalo o presione 1. También puede decir ayuda con reservas u horario de servicio."
 },
 "Or use the keypad. Press 1 to speak with someone. Press 2 for transportation request help. Press 3 for service areas and business hours. Press 4 for ambulance services. Press 5 to leave a voicemail.": {
  "fr": "Ou utilisez le clavier. Appuyez sur le 1 pour parler à quelqu'un. Appuyez sur le 2 pour l'aide aux demandes de transport. Appuyez sur le 3 pour les zones de service et les heures d'ouverture. Appuyez sur le 4 pour les services d'ambulance. Appuyez sur le 5 pour laisser un message vocal.",
  "es": "O use el teclado. Presione 1 para hablar con alguien. Presione 2 para ayuda con solicitudes de transporte. Presione 3 para áreas de servicio y horarios. Presione 4 para servicios de ambulancia. Presione 5 para dejar un mensaje de voz."
 },
 "Press 1 to speak with someone. Press 2 for booking help. Press 3 for service areas and business hours. Press 4 for ambulance services. Press 5 to leave a voicemail.": {
  "fr": "Appuyez sur le 1 pour parler à quelqu'un. Appuyez sur le 2 pour l'aide à la réservation. Appuyez sur le 3 pour les zones de service et les heures d'ouverture. Appuyez sur le 4 pour les services d'ambulance. Appuyez sur le 5 pour laisser un message vocal.",
  "es": "Presione 1 para hablar con alguien. Presione 2 para ayuda con reservas. Presione 3 para áreas de servicio y horarios. Presione 4 para servicios de ambulancia. Presione 5 para dejar un mensaje de voz."
 },
 "Or use the keypad. Press 1 for dispatch. Press 2 for transportation request help. Press 3 for service areas and business hours. Press 4 for ambulance services. Press 5 to leave a voicemail.": {
  "fr": "Ou utilisez le clavier. Appuyez sur le 1 pour la répartition. Appuyez sur le 2 pour l'aide aux demandes de transport. Appuyez sur le 3 pour les zones de service et les heures d'ouverture. Appuyez sur le 4 pour les services d'ambulance. Appuyez sur le 5 pour laisser un message vocal.",
  "es": "O use el teclado. Presione 1 para despacho. Presione 2 para ayuda con solicitudes de transporte. Presione 3 para áreas de servicio y horarios. Presione 4 para servicios de ambulancia. Presione 5 para dejar un mensaje de voz."
 },
 "Press 1 for dispatch. Press 2 for booking help. Press 3 for service areas and business hours. Press 4 for ambulance services. Press 5 to leave a voicemail.": {
  "fr": "Appuyez sur le 1 pour la répartition. Appuyez sur le 2 pour l'aide à la réservation. Appuyez sur le 3 pour les zones de service et les heures d'ouverture. Appuyez sur le 4 pour les services d'ambulance. Appuyez sur le 5 pour laisser un message vocal.",
  "es": "Presione 1 para despacho. Presione 2 para ayuda con reservas. Presione 3 para áreas de servicio y horarios. Presione 4 para servicios de ambulancia. Presione 5 para dejar un mensaje de voz."
 },
 "Take your time. I am listening.": {
  "fr": "Prenez votre temps. Je vous écoute.",
  "es": "Tómese su tiempo. Lo estoy escuchando."
 },
 "Thank you for calling Nexus Medical Transit. You've reached the Nexus Medical Transit virtual assistant. I'm here to help you schedule transportation, check the status of an existing trip, answer questions about our services, or connect you with the appropriate team. How may I assist you today?": {
  "fr": "Merci d'avoir appelé Nexus Medical Transit. Vous êtes en communication avec l'assistant virtuel de Nexus Medical Transit. Je suis là pour vous aider à planifier un transport, vérifier l'état d'un trajet existant, répondre à vos questions sur nos services ou vous mettre en relation avec la bonne équipe. Comment puis-je vous aider aujourd'hui?",
  "es": "Gracias por llamar a Nexus Medical Transit. Se ha comunicado con el asistente virtual de Nexus Medical Transit. Estoy aquí para ayudarle a programar transporte, verificar el estado de un viaje existente, responder preguntas sobre nuestros servicios o conectarlo con el equipo adecuado. ¿Cómo puedo ayudarle hoy?"
 },
 "Thank you for calling Nexus Medical Transit. You've reached the Nexus Medical Transit virtual assistant. Our dispatch team is currently unavailable. Please leave a voicemail after the tone and we will return your call.": {
  "fr": "Merci d'avoir appelé Nexus Medical Transit. Vous êtes en communication avec l'assistant virtuel de Nexus Medical Transit. Notre équipe de répartition est actuellement indisponible. Veuillez laisser un message vocal après le signal sonore et nous vous rappellerons.",
  "es": "Gracias por llamar a Nexus Medical Transit. Se ha comunicado con el asistente virtual de Nexus Medical Transit. Nuestro equipo de despacho no está disponible en este momento. Por favor deje un mensaje de voz después del tono y le devolveremos la llamada."
 },
 " For privacy, I can only collect general callback information until a Nexus representative joins the call.": {
  "fr": " Par souci de confidentialité, je ne peux recueillir que des informations générales de rappel jusqu'à ce qu'un représentant de Nexus se joigne à l'appel.",
  "es": " Por privacidad, solo puedo recopilar información general de contacto hasta que un representante de Nexus se una a la llamada."
 },
 "Please hold while I connect you with Nexus dispatch.": {
  "fr": "Veuillez patienter pendant que je vous mets en relation avec la répartition de Nexus.",
  "es": "Por favor espere mientras lo conecto con el despacho de Nexus."
 },
 "Please hold while I connect you with the Washington D C regional dispatch center.": {
  "fr": "Veuillez patienter pendant que je vous mets en relation avec le centre de répartition régional de Washington D C.",
  "es": "Por favor espere mientras lo conecto con el centro de despacho regional de Washington D C."
 },
 "Please hold while I connect you with the Maryland regional dispatch center.": {
  "fr": "Veuillez patienter pendant que je vous mets en relation avec le centre de répartition régional du Maryland.",
  "es": "Por favor espere mientras lo conecto con el centro de despacho regional de Maryland."
 },
 "Dispatch is temporarily unavailable. Please leave a voicemail and we will return your call.": {
  "fr": "La répartition est temporairement indisponible. Veuillez laisser un message vocal et nous vous rappellerons.",
  "es": "El despacho no está disponible temporalmente. Por favor deje un mensaje de voz y le devolveremos la llamada."
 },
 "I can help with trip status.": {
  "fr": "Je peux vous aider avec l'état de votre trajet.",
  "es": "Puedo ayudarle con el estado de su viaje."
 },
 "For active trip issues or if a driver cannot be located, I will connect you with dispatch now.": {
  "fr": "Pour les problèmes de trajet en cours ou si un chauffeur est introuvable, je vous mets en relation avec la répartition dès maintenant.",
  "es": "Para problemas con un viaje en curso o si no se puede localizar a un conductor, lo conectaré con despacho ahora."
 },
 "Thank you. I can route facility and hospital scheduling requests to the appropriate Nexus team.": {
  "fr": "Merci. Je peux acheminer les demandes de planification des établissements et des hôpitaux à la bonne équipe Nexus.",
  "es": "Gracias. Puedo dirigir las solicitudes de programación de centros y hospitales al equipo adecuado de Nexus."
 },
 "Please hold while I connect you with dispatch for time-sensitive coordination.": {
  "fr": "Veuillez patienter pendant que je vous mets en relation avec la répartition pour une coordination urgente.",
  "es": "Por favor espere mientras lo conecto con despacho para una coordinación urgente."
 },
 "I can help with billing questions.": {
  "fr": "Je peux vous aider avec les questions de facturation.",
  "es": "Puedo ayudarle con preguntas de facturación."
 },
 "For account-specific billing support, I can connect you with a Nexus representative now.": {
  "fr": "Pour une aide à la facturation liée à votre compte, je peux vous mettre en relation avec un représentant de Nexus dès maintenant.",
  "es": "Para ayuda de facturación específica de su cuenta, puedo conectarlo con un representante de Nexus ahora."
 },
 "I can submit a general callback request, or you can book online at m-y-n-e-x-u-s-r-i-d-e dot com.": {
  "fr": "Je peux soumettre une demande générale de rappel, ou vous pouvez réserver en ligne à m-y-n-e-x-u-s-r-i-d-e point com.",
  "es": "Puedo enviar una solicitud general de devolución de llamada, o puede reservar en línea en m-y-n-e-x-u-s-r-i-d-e punto com."
 },
 "Please note that this is not a confirmed reservation until a Nexus representative confirms availability, pickup details, and pricing.": {
  "fr": "Veuillez noter qu'il ne s'agit pas d'une réservation confirmée tant qu'un représentant de Nexus n'a pas confirmé la disponibilité, les détails de la prise en charge et le tarif.",
  "es": "Tenga en cuenta que esto no es una reserva confirmada hasta que un representante de Nexus confirme la disponibilidad, los detalles de recogida y el precio."
 },
 "If you would like to speak to dispatch now, say dispatch or press 1.": {
  "fr": "Si vous souhaitez parler à la répartition maintenant, dites « dispatch » ou appuyez sur le 1.",
  "es": "Si desea hablar con despacho ahora, diga « dispatch » o presione 1."
 },
 "Nexus Medical Transit provides ambulatory, wheelchair, stretcher, and bariatric transportation services.": {
  "fr": "Nexus Medical Transit offre des services de transport ambulatoire, en fauteuil roulant, en civière et bariatrique.",
  "es": "Nexus Medical Transit ofrece servicios de transporte ambulatorio, en silla de ruedas, en camilla y bariátrico."
 },
 "For current service areas and business hours, please visit nexusmt dot com. You can also say dispatch, representative, or human to speak with our team.": {
  "fr": "Pour les zones de service et les heures d'ouverture actuelles, veuillez visiter nexusmt point com. Vous pouvez aussi dire « dispatch », « representative » ou « human » pour parler à notre équipe.",
  "es": "Para conocer las áreas de servicio y el horario de atención actuales, visite nexusmt punto com. También puede decir « dispatch », « representative » o « human » para hablar con nuestro equipo."
 },
 "I will connect you with Nexus dispatch for further assistance.": {
  "fr": "Je vais vous mettre en relation avec la répartition de Nexus pour plus d'aide.",
  "es": "Lo conectaré con el despacho de Nexus para más ayuda."
 },
 "I was unable to understand the request. Please leave a voicemail and we will return your call.": {
  "fr": "Je n'ai pas pu comprendre la demande. Veuillez laisser un message vocal et nous vous rappellerons.",
  "es": "No pude entender la solicitud. Por favor deje un mensaje de voz y le devolveremos la llamada."
 },
 "I was unable to understand the request. Please call back and say dispatch for a live representative.": {
  "fr": "Je n'ai pas pu comprendre la demande. Veuillez rappeler et dire « dispatch » pour parler à un représentant en direct.",
  "es": "No pude entender la solicitud. Por favor llame de nuevo y diga « dispatch » para hablar con un representante en vivo."
 },
 "Dispatch transfer is temporarily unavailable. Please call back shortly.": {
  "fr": "Le transfert vers la répartition est temporairement indisponible. Veuillez rappeler sous peu.",
  "es": "La transferencia a despacho no está disponible temporalmente. Por favor llame de nuevo en breve."
 },
 "The primary dispatch line is unavailable. Please hold while I try our secondary dispatch line.": {
  "fr": "La ligne principale de répartition est indisponible. Veuillez patienter pendant que j'essaie notre ligne de répartition secondaire.",
  "es": "La línea principal de despacho no está disponible. Por favor espere mientras intento con nuestra línea secundaria de despacho."
 },
 "We were unable to reach dispatch. Please leave a voicemail and we will return your call.": {
  "fr": "Nous n'avons pas pu joindre la répartition. Veuillez laisser un message vocal et nous vous rappellerons.",
  "es": "No pudimos comunicarnos con despacho. Por favor deje un mensaje de voz y le devolveremos la llamada."
 },
 "Before you go, here are two quicker options. Press 1, and I will text the booking link to this phone, so you can book your trip online anytime. Press 2 to hear how booking works. Or press 3 to leave a voicemail, and we will return your call.": {
  "fr": "Avant de partir, voici deux options plus rapides. Appuyez sur le 1, et je vous enverrai le lien de réservation par texto sur ce téléphone, afin que vous puissiez réserver votre trajet en ligne en tout temps. Appuyez sur le 2 pour savoir comment fonctionne la réservation. Ou appuyez sur le 3 pour laisser un message vocal, et nous vous rappellerons.",
  "es": "Antes de irse, aquí tiene dos opciones más rápidas. Presione 1, y le enviaré el enlace de reserva por mensaje de texto a este teléfono, para que pueda reservar su viaje en línea en cualquier momento. Presione 2 para escuchar cómo funciona la reserva. O presione 3 para dejar un mensaje de voz, y le devolveremos la llamada."
 },
 "You can book a trip anytime on our website. The address is m-y-n-e-x-u-s-r-i-d-e dot com. Tap Book a Ride to start.": {
  "fr": "Vous pouvez réserver un trajet en tout temps sur notre site web. L'adresse est m-y-n-e-x-u-s-r-i-d-e point com. Touchez Réserver un trajet pour commencer.",
  "es": "Puede reservar un viaje en cualquier momento en nuestro sitio web. La dirección es m-y-n-e-x-u-s-r-i-d-e punto com. Toque Reservar un viaje para empezar."
 },
 "Have these ready: the pickup address, where you are going, the date and time, and the kind of ride you need — ambulatory, wheelchair, stretcher, or bariatric.": {
  "fr": "Ayez ceci sous la main : l'adresse de prise en charge, votre destination, la date et l'heure, et le type de transport dont vous avez besoin — ambulatoire, fauteuil roulant, civière ou bariatrique.",
  "es": "Tenga esto listo: la dirección de recogida, a dónde va, la fecha y la hora, y el tipo de viaje que necesita: ambulatorio, silla de ruedas, camilla o bariátrico."
 },
 "When you finish, you will get a confirmation by text and email. Please note that a trip is not confirmed until a Nexus representative confirms availability, pickup details, and pricing.": {
  "fr": "Lorsque vous aurez terminé, vous recevrez une confirmation par texto et par courriel. Veuillez noter qu'un trajet n'est pas confirmé tant qu'un représentant de Nexus n'a pas confirmé la disponibilité, les détails de la prise en charge et le tarif.",
  "es": "Cuando termine, recibirá una confirmación por mensaje de texto y correo electrónico. Tenga en cuenta que un viaje no está confirmado hasta que un representante de Nexus confirme la disponibilidad, los detalles de recogida y el precio."
 },
 "For non-urgent questions, you can also email us at contact at nexusmt dot com.": {
  "fr": "Pour les questions non urgentes, vous pouvez aussi nous écrire à contact arobase nexusmt point com.",
  "es": "Para preguntas no urgentes, también puede escribirnos a contact arroba nexusmt punto com."
 },
 "And remember, if this is an emergency, hang up and dial 9 1 1.": {
  "fr": "Et rappelez-vous, en cas d'urgence, raccrochez et composez le 9 1 1.",
  "es": "Y recuerde, si esto es una emergencia, cuelgue y marque el 9 1 1."
 },
 "Press 2 to hear how booking works, or press 3 to leave a voicemail. Or simply hang up.": {
  "fr": "Appuyez sur le 2 pour savoir comment fonctionne la réservation, ou appuyez sur le 3 pour laisser un message vocal. Ou raccrochez simplement.",
  "es": "Presione 2 para escuchar cómo funciona la reserva, o presione 3 para dejar un mensaje de voz. O simplemente cuelgue."
 },
 "Press 1, and I will text the booking link to this phone. Or press 3 to leave a voicemail. Or simply hang up.": {
  "fr": "Appuyez sur le 1, et je vous enverrai le lien de réservation par texto sur ce téléphone. Ou appuyez sur le 3 pour laisser un message vocal. Ou raccrochez simplement.",
  "es": "Presione 1, y le enviaré el enlace de reserva por mensaje de texto a este teléfono. O presione 3 para dejar un mensaje de voz. O simplemente cuelgue."
 },
 "I have sent the booking link to this phone by text message. Tap the link anytime to book your trip online.": {
  "fr": "J'ai envoyé le lien de réservation à ce téléphone par texto. Touchez le lien en tout temps pour réserver votre trajet en ligne.",
  "es": "He enviado el enlace de reserva a este teléfono por mensaje de texto. Toque el enlace en cualquier momento para reservar su viaje en línea."
 },
 "I could not text a link to this number. You can still book anytime at m-y-n-e-x-u-s-r-i-d-e dot com, or press 3 to leave a voicemail.": {
  "fr": "Je n'ai pas pu envoyer de lien par texto à ce numéro. Vous pouvez toujours réserver en tout temps à m-y-n-e-x-u-s-r-i-d-e point com, ou appuyer sur le 3 pour laisser un message vocal.",
  "es": "No pude enviar un enlace por mensaje de texto a este número. Aún puede reservar en cualquier momento en m-y-n-e-x-u-s-r-i-d-e punto com, o presione 3 para dejar un mensaje de voz."
 },
 "Thank you for calling Nexus Medical Transit. Goodbye.": {
  "fr": "Merci d'avoir appelé Nexus Medical Transit. Au revoir.",
  "es": "Gracias por llamar a Nexus Medical Transit. Adiós."
 },
 "Sorry, I did not catch that.": {
  "fr": "Désolé, je n'ai pas bien compris.",
  "es": "Lo siento, no entendí."
 },
 "You have reached Nexus ambulance services. If this is a medical emergency, hang up and dial 9 1 1. Press 1 to request a new ambulance transport. Press 2 for interfacility transfers and hospital discharges. Press 3 for the status of an ambulance trip in progress. Press 4 for ambulance billing and insurance. Press 5 for facility partnerships and contracts. Press 0 to return to the main menu.": {
  "fr": "Vous avez joint les services d'ambulance de Nexus. S'il s'agit d'une urgence médicale, raccrochez et composez le 9 1 1. Appuyez sur le 1 pour demander un nouveau transport en ambulance. Appuyez sur le 2 pour les transferts entre établissements et les sorties d'hôpital. Appuyez sur le 3 pour l'état d'un transport en ambulance en cours. Appuyez sur le 4 pour la facturation et l'assurance ambulance. Appuyez sur le 5 pour les partenariats et les contrats avec les établissements. Appuyez sur le 0 pour revenir au menu principal.",
  "es": "Ha llamado a los servicios de ambulancia de Nexus. Si esto es una emergencia médica, cuelgue y marque el 9 1 1. Presione 1 para solicitar un nuevo transporte en ambulancia. Presione 2 para traslados entre centros y altas hospitalarias. Presione 3 para el estado de un viaje en ambulancia en curso. Presione 4 para facturación y seguros de ambulancia. Presione 5 para alianzas y contratos con centros. Presione 0 para volver al menú principal."
 },
 "For a new ambulance transport request, I will connect you with Nexus dispatch now.": {
  "fr": "Pour une nouvelle demande de transport en ambulance, je vous mets en relation avec la répartition de Nexus dès maintenant.",
  "es": "Para una nueva solicitud de transporte en ambulancia, lo conectaré con el despacho de Nexus ahora."
 },
 "For interfacility transfers and hospital discharges, I will connect you with Nexus dispatch for coordination.": {
  "fr": "Pour les transferts entre établissements et les sorties d’hôpital, je vous mets en relation avec la répartition de Nexus pour la coordination.",
  "es": "Para traslados entre centros y altas hospitalarias, lo conectaré con el despacho de Nexus para la coordinación."
 },
 "For the status of an ambulance trip in progress, I will connect you with Nexus dispatch now.": {
  "fr": "Pour l'état d'un transport en ambulance en cours, je vous mets en relation avec la répartition de Nexus dès maintenant.",
  "es": "Para el estado de un viaje en ambulancia en curso, lo conectaré con el despacho de Nexus ahora."
 },
 "For ambulance billing and insurance questions, I will connect you with a Nexus representative now.": {
  "fr": "Pour les questions de facturation et d'assurance ambulance, je vous mets en relation avec un représentant de Nexus dès maintenant.",
  "es": "Para preguntas de facturación y seguros de ambulancia, lo conectaré con un representante de Nexus ahora."
 },
 "For facility partnerships and contracts, I will connect you with our team now.": {
  "fr": "Pour les partenariats et les contrats avec les établissements, je vous mets en relation avec notre équipe dès maintenant.",
  "es": "Para alianzas y contratos con centros, lo conectaré con nuestro equipo ahora."
 },
 "Please leave your name, your callback number, and a brief message after the tone. Please don't share medical details in your message. We will return your call as soon as possible.": {
  "fr": "Veuillez laisser votre nom, votre numéro de rappel et un bref message après le signal sonore. Veuillez ne pas communiquer de détails médicaux dans votre message. Nous vous rappellerons dès que possible.",
  "es": "Por favor deje su nombre, su número de teléfono para devolverle la llamada y un mensaje breve después del tono. Por favor no comparta detalles médicos en su mensaje. Le devolveremos la llamada lo antes posible."
 },
 "Thank you. Your message has been recorded. We will return your call as soon as possible.": {
  "fr": "Merci. Votre message a été enregistré. Nous vous rappellerons dès que possible.",
  "es": "Gracias. Su mensaje ha sido grabado. Le devolveremos la llamada lo antes posible."
 },
 "We were unable to record your message. Please hold while I connect you to voicemail.": {
  "fr": "Nous n’avons pas pu enregistrer votre message. Veuillez patienter pendant que je vous connecte à la messagerie vocale.",
  "es": "No pudimos grabar su mensaje. Por favor espere mientras lo conecto con el buzón de voz."
 },
 "Our automated system is unavailable. Please hold while I connect you with Nexus dispatch.": {
  "fr": "Notre système automatisé est indisponible. Veuillez patienter pendant que je vous mets en relation avec la répartition de Nexus.",
  "es": "Nuestro sistema automatizado no está disponible. Por favor espere mientras lo conecto con el despacho de Nexus."
 },
 "Our phone system is temporarily unavailable. Please call back shortly.": {
  "fr": "Notre système téléphonique est temporairement indisponible. Veuillez rappeler sous peu.",
  "es": "Nuestro sistema telefónico no está disponible temporalmente. Por favor llame de nuevo en breve."
 },
 "Connecting you to the caller through the Nexus business line.": {
  "fr": "Je vous mets en relation avec l'appelant via la ligne professionnelle Nexus.",
  "es": "Conectándolo con la persona que llama a través de la línea comercial de Nexus."
 },
 "Thank you for calling Nexus Medical Transit. You've reached the Nexus Medical Transit virtual assistant. Our team is currently unavailable. Please leave a voicemail after the tone and we will return your call.": {
  "fr": "Merci d'avoir appelé Nexus Medical Transit. Vous êtes en communication avec l'assistant virtuel de Nexus Medical Transit. Notre équipe est actuellement indisponible. Veuillez laisser un message vocal après le signal sonore et nous vous rappellerons.",
  "es": "Gracias por llamar a Nexus Medical Transit. Se ha comunicado con el asistente virtual de Nexus Medical Transit. Nuestro equipo no está disponible en este momento. Por favor deje un mensaje de voz después del tono y le devolveremos la llamada."
 },
 "Please hold while I connect you with someone from our team.": {
  "fr": "Veuillez patienter pendant que je vous mets en relation avec quelqu'un de notre équipe.",
  "es": "Por favor espere mientras lo comunico con alguien de nuestro equipo."
 },
 "For active trip issues or if a driver cannot be located, I will connect you with someone from our team now.": {
  "fr": "Pour un trajet en cours ou si le chauffeur est introuvable, je vous mets en relation avec quelqu'un de notre équipe dès maintenant.",
  "es": "Para problemas con un viaje en curso o si no se puede localizar al conductor, lo comunicaré con alguien de nuestro equipo ahora."
 },
 "Please hold while I connect you with someone from our team for time-sensitive coordination.": {
  "fr": "Veuillez patienter pendant que je vous mets en relation avec quelqu'un de notre équipe pour une coordination urgente.",
  "es": "Por favor espere mientras lo comunico con alguien de nuestro equipo para una coordinación urgente."
 },
 "If you would like to speak with someone now, just say so or press 1.": {
  "fr": "Si vous souhaitez parler à quelqu'un maintenant, dites-le ou appuyez sur le 1.",
  "es": "Si desea hablar con alguien ahora, dígalo o presione 1."
 },
 "For current service areas and business hours, please visit nexusmt dot com. You can also press 1 to speak with someone from our team.": {
  "fr": "Pour les zones de service et les heures d'ouverture actuelles, veuillez visiter nexusmt point com. Vous pouvez aussi appuyer sur le 1 pour parler à quelqu'un de notre équipe.",
  "es": "Para conocer las áreas de servicio y el horario de atención actuales, visite nexusmt punto com. También puede presionar 1 para hablar con alguien de nuestro equipo."
 },
 "I will connect you with someone from our team for further assistance.": {
  "fr": "Je vais vous mettre en relation avec quelqu'un de notre équipe pour plus d'aide.",
  "es": "Lo comunicaré con alguien de nuestro equipo para ayudarle mejor."
 },
 "I was unable to understand the request. Please call back and press 1 to speak with someone from our team.": {
  "fr": "Je n'ai pas pu comprendre la demande. Veuillez rappeler et appuyer sur le 1 pour parler à quelqu'un de notre équipe.",
  "es": "No pude entender la solicitud. Por favor llame de nuevo y presione 1 para hablar con alguien de nuestro equipo."
 },
 "That number is unavailable. Please hold while I try another number.": {
  "fr": "Ce numéro est indisponible. Veuillez patienter pendant que j'essaie un autre numéro.",
  "es": "Ese número no está disponible. Por favor espere mientras intento con otro número."
 },
 "We were unable to reach anyone. Please leave a voicemail and we will return your call.": {
  "fr": "Nous n'avons pas pu joindre personne. Veuillez laisser un message vocal et nous vous rappellerons.",
  "es": "No pudimos comunicarnos con nadie. Por favor deje un mensaje de voz y le devolveremos la llamada."
 },
 "For a new ambulance transport request, I will connect you with someone from our team now.": {
  "fr": "Pour une nouvelle demande de transport en ambulance, je vais vous mettre en relation avec quelqu'un de notre équipe.",
  "es": "Para una nueva solicitud de transporte en ambulancia, lo comunicaré con alguien de nuestro equipo ahora."
 },
 "For interfacility transfers and hospital discharges, I will connect you with someone from our team for coordination.": {
  "fr": "Pour les transferts entre établissements et les sorties d'hôpital, je vais vous mettre en relation avec quelqu'un de notre équipe pour la coordination.",
  "es": "Para traslados entre centros y altas hospitalarias, lo comunicaré con alguien de nuestro equipo para la coordinación."
 },
 "For the status of an ambulance trip in progress, I will connect you with someone from our team now.": {
  "fr": "Pour connaître l'état d'un transport en ambulance en cours, je vais vous mettre en relation avec quelqu'un de notre équipe.",
  "es": "Para el estado de un transporte en ambulancia en curso, lo comunicaré con alguien de nuestro equipo ahora."
 },
 "For ambulance billing and insurance questions, I will connect you with someone from our team now.": {
  "fr": "Pour les questions de facturation et d'assurance ambulance, je vais vous mettre en relation avec quelqu'un de notre équipe.",
  "es": "Para preguntas de facturación y seguros de ambulancia, lo comunicaré con alguien de nuestro equipo ahora."
 },
 "Our automated system is unavailable. Please hold while I connect you with someone from our team.": {
  "fr": "Notre système automatisé est indisponible. Veuillez patienter pendant que je vous mets en relation avec quelqu'un de notre équipe.",
  "es": "Nuestro sistema automatizado no está disponible. Por favor espere mientras lo comunico con alguien de nuestro equipo."
 },
 "For account-specific billing support, I can connect you with someone from our team now.": {
  "fr": "Pour l'aide à la facturation liée à votre compte, je peux vous mettre en relation avec quelqu'un de notre équipe dès maintenant.",
  "es": "Para ayuda con la facturación de su cuenta, puedo comunicarlo con alguien de nuestro equipo ahora."
 },
 "No one is available right now. Please leave a voicemail and we will return your call.": {
  "fr": "Personne n'est disponible pour le moment. Veuillez laisser un message vocal et nous vous rappellerons.",
  "es": "Nadie está disponible en este momento. Por favor deje un mensaje de voz y le devolveremos la llamada."
 },
 "We cannot connect you right now. Please call back shortly.": {
  "fr": "Nous ne pouvons pas vous mettre en relation pour le moment. Veuillez rappeler sous peu.",
  "es": "No podemos comunicarlo en este momento. Por favor llame de nuevo en breve."
 },
 " For privacy, I can only collect general callback information until someone from our team joins the call.": {
  "fr": " Par souci de confidentialité, je ne peux recueillir que des informations générales de rappel jusqu'à ce que quelqu'un de notre équipe se joigne à l'appel.",
  "es": " Por privacidad, solo puedo recopilar información general de contacto hasta que alguien de nuestro equipo se una a la llamada."
 },
 "Please note that this is not a confirmed reservation until someone from our team confirms availability, pickup details, and pricing.": {
  "fr": "Veuillez noter qu'il ne s'agit pas d'une réservation confirmée tant que quelqu'un de notre équipe n'a pas confirmé la disponibilité, les détails de la prise en charge et le tarif.",
  "es": "Tenga en cuenta que esto no es una reserva confirmada hasta que alguien de nuestro equipo confirme la disponibilidad, los detalles de recogida y el precio."
 },
 "When you finish, you will get a confirmation by text and email. Please note that a trip is not confirmed until someone from our team confirms availability, pickup details, and pricing.": {
  "fr": "Lorsque vous aurez terminé, vous recevrez une confirmation par texto et par courriel. Veuillez noter qu'un trajet n'est pas confirmé tant que quelqu'un de notre équipe n'a pas confirmé la disponibilité, les détails de la prise en charge et le tarif.",
  "es": "Cuando termine, recibirá una confirmación por mensaje de texto y correo electrónico. Tenga en cuenta que un viaje no está confirmado hasta que alguien de nuestro equipo confirme la disponibilidad, los detalles de recogida y el precio."
 }
};
function normVoiceLang(value){const v=clean(value).toLowerCase();return v==='fr'?'fr':v==='es'?'es':'en'}
function voiceLangFromDigits(digits){return digits==='2'?'fr':digits==='3'?'es':'en'}
function voiceLangOf(config){return normVoiceLang(config?.lang||'en')}
function voiceTrText(lang,text){const resolved=normVoiceLang(lang);if(resolved==='en')return text;const entry=VOICE_STRINGS[text];return (entry&&entry[resolved])||text}
function getVoiceConfig(lang='en'){
 const resolvedLang=normVoiceLang(lang);
 const langVoice=resolvedLang==='fr'?{voiceName:'Polly.Celine',voiceLanguage:'fr-FR'}:resolvedLang==='es'?{voiceName:'Polly.Lucia',voiceLanguage:'es-ES'}:null;
 const tz=clean(process.env.BUSINESS_HOURS_TZ)||'America/New_York';
 const businessDaysRaw=clean(process.env.BUSINESS_HOURS_DAYS)||'1,2,3,4,5';
 const businessDays=new Set(businessDaysRaw.split(',').map((x)=>Number(x.trim())).filter((n)=>Number.isFinite(n)&&n>=1&&n<=7));
 const callerId=clean(process.env.DISPATCH_CALLER_ID)||'+18886395766';
 const primaryDispatch=clean(process.env.DISPATCH_PRIMARY_NUMBER||process.env.DISPATCH_PHONE||'');
 const secondaryDispatch=clean(process.env.DISPATCH_SECONDARY_NUMBER||'');
 const dispatchMdPrimary=clean(process.env.DISPATCH_MD_NUMBER||process.env.DISPATCH_REGIONAL_MD_NUMBER||'');
 const dispatchDcPrimary=clean(process.env.DISPATCH_DC_NUMBER||process.env.DISPATCH_REGIONAL_DC_NUMBER||'');
 const dispatchMdSecondary=clean(process.env.DISPATCH_MD_SECONDARY_NUMBER||'');
 const dispatchDcSecondary=clean(process.env.DISPATCH_DC_SECONDARY_NUMBER||'');
 const dispatchMdAreaCodes=new Set((clean(process.env.DISPATCH_MD_AREA_CODES)||'227,240,301,410,443,667').split(',').map((code)=>code.trim()).filter((code)=>/^\d{3}$/.test(code)));
 const dispatchDcAreaCodes=new Set((clean(process.env.DISPATCH_DC_AREA_CODES)||'202,771').split(',').map((code)=>code.trim()).filter((code)=>/^\d{3}$/.test(code)));
 const supportPhoneE164=clean(process.env.DISPATCH_PHONE||process.env.NEXUS_DISPATCH_PHONE||'+18887604990');
 const supportPhone=formatPhoneDisplay(supportPhoneE164);
 const afterHoursVoicemail=clean(process.env.AFTER_HOURS_VOICEMAIL_NUMBER||'');
 const streamUrl=clean(process.env.TWILIO_MEDIA_STREAM_URL||'');
 const voiceName=clean(process.env.TWILIO_VOICE_NAME||'Polly.Joanna-Neural');
 const voiceLanguage=clean(process.env.TWILIO_VOICE_LANGUAGE||'en-US');
 const voiceMenuInitialPrompt=clean(process.env.VOICE_MENU_INITIAL_PROMPT||'Please tell me what you need, or press 1 to speak with someone.');
 const voiceMenuRetryPrompt=clean(process.env.VOICE_MENU_RETRY_PROMPT||'Sorry, I did not catch that. Please take your time and say your request after the tone.');
 const voiceMenuHelpPromptInitial=clean(process.env.VOICE_MENU_HELP_PROMPT_INITIAL||'If you would like to speak with someone, just say so, or press 1 at any time.');
 const voiceMenuHelpPromptRetry=clean(process.env.VOICE_MENU_HELP_PROMPT_RETRY||'If you would like to speak with someone, say so or press 1. You can also say booking help or service hours.');
 const voiceMenuKeypadPromptInitial=clean(process.env.VOICE_MENU_KEYPAD_PROMPT_INITIAL||'Or use the keypad. Press 1 to speak with someone. Press 2 for transportation request help. Press 3 for service areas and business hours. Press 4 for ambulance services. Press 5 to leave a voicemail.');
 const voiceMenuKeypadPromptRetry=clean(process.env.VOICE_MENU_KEYPAD_PROMPT_RETRY||'Press 1 to speak with someone. Press 2 for booking help. Press 3 for service areas and business hours. Press 4 for ambulance services. Press 5 to leave a voicemail.');
 const voiceMenuListenPrompt=clean(process.env.VOICE_MENU_LISTEN_PROMPT||'Take your time. I am listening.');
 const voiceMenuGatherTimeout=parseBoundedInt(process.env.VOICE_MENU_GATHER_TIMEOUT,10,4,20);
 const voiceMenuSpeechTimeout=parseBoundedInt(process.env.VOICE_MENU_SPEECH_TIMEOUT,5,2,12);
 const voiceMenuPreGatherPause=parseBoundedInt(process.env.VOICE_MENU_PRE_GATHER_PAUSE,2,0,5);
 const voiceMenuPostGatherPause=parseBoundedInt(process.env.VOICE_MENU_POST_GATHER_PAUSE,2,0,5);
 const nonPhiMode=String(process.env.NON_PHI_MODE||'true').toLowerCase()!=='false';
 const allowPhiIntake=String(process.env.ALLOW_PHI_INTAKE||'false').toLowerCase()==='true';
 return {
  callerId,
  primaryDispatch,
  secondaryDispatch,
  dispatchMdPrimary,
  dispatchDcPrimary,
  dispatchMdSecondary,
  dispatchDcSecondary,
  dispatchMdAreaCodes,
  dispatchDcAreaCodes,
  supportPhone,
  supportPhoneE164,
  afterHoursVoicemail,
  streamUrl,
  voiceName:langVoice?.voiceName||voiceName,
  voiceLanguage:langVoice?.voiceLanguage||voiceLanguage,
  lang:resolvedLang,
  voiceMenuInitialPrompt,
  voiceMenuRetryPrompt,
  voiceMenuHelpPromptInitial,
  voiceMenuHelpPromptRetry,
  voiceMenuKeypadPromptInitial,
  voiceMenuKeypadPromptRetry,
  voiceMenuListenPrompt,
  voiceMenuGatherTimeout,
  voiceMenuSpeechTimeout,
  voiceMenuPreGatherPause,
  voiceMenuPostGatherPause,
  nonPhiMode,
  allowPhiIntake,
  businessHoursTz:tz,
  businessDays,
  businessStartMinutes:parseHmToMinutes(process.env.BUSINESS_HOURS_START,8*60),
  businessEndMinutes:parseHmToMinutes(process.env.BUSINESS_HOURS_END,18*60),
 };
}
function formatPhoneDisplay(value){
 const digits=String(value||'').replace(/\D/g,'');
 const normalized=digits.length===11&&digits.startsWith('1')?digits.slice(1):digits;
 if(normalized.length===10)return `(${normalized.slice(0,3)}) ${normalized.slice(3,6)}-${normalized.slice(6)}`;
 return clean(value)||'(888) 760-4990';
}
function sayTag(text,config){
 const voice=xmlEscape(config?.voiceName||'Polly.Joanna-Neural');
 const language=xmlEscape(config?.voiceLanguage||'en-US');
 return `<Say voice="${voice}" language="${language}">${xmlEscape(voiceTrText(config?.lang,text))}</Say>`;
}
function toE164(value){
 const digits=String(value||'').replace(/\D/g,'');
 if(digits.length===11&&digits.startsWith('1'))return `+${digits}`;
 if(digits.length===10)return `+1${digits}`;
 return clean(value);
}
// Owner outbound dialing (hidden main-menu option 9): only Anthony's own
// caller numbers can start it, and the outbound leg shows the Nexus main
// line as caller ID. The option is never announced in the spoken menu;
// any other caller pressing 9 gets the normal invalid-input handling.
const OWNER_DIAL_NUMBERS=['+13015007946','+12022702174'];
const OWNER_OUTBOUND_CALLER_ID='+18886395766';
function isOwnerCaller(from){
 const digits=String(from||'').replace(/\D/g,'');
 if(digits.length<10)return false;
 const last10=digits.slice(-10);
 return OWNER_DIAL_NUMBERS.some(n=>n.slice(-10)===last10);
}
function normalizeOutboundDialNumber(raw){
 const digits=String(raw||'').replace(/\D/g,'');
 if(digits.length===10)return `+1${digits}`;
 if(digits.length===11&&digits.startsWith('1'))return `+${digits}`;
 return '';
}
function voiceOutboundPromptTwiml(config,retry=false){
 const action=xmlEscape(voiceRouteUrl('outbound-handle',`attempt=${retry?2:1}`,config?.lang));
 const menuUrl=xmlEscape(voiceRouteUrl('menu','',config?.lang));
 const prompt=retry
  ?"That number doesn't look right. Enter the number you want to call, then press pound."
  :'Enter the number you want to call, then press pound.';
 return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Gather finishOnKey="#" timeout="15" action="${action}" method="POST">\n    ${sayTag(prompt,config)}\n  </Gather>\n  <Redirect method="POST">${menuUrl}</Redirect>\n</Response>`;
}
function voiceOwnerMenuTwiml(config){
 // Owner fast path: owners who selected a language (or timed out into the
 // English menu) get one short barge-in Gather instead of the long opening
 // script + pre-Gather pauses, which Twilio cannot collect digits during.
 // Every digit is handled by the existing menu-handle route, so 9 reaches
 // the outbound prompt immediately and 1/2/3/4/5 behave exactly as in the
 // full menu. No input falls through to the full (unchanged) main menu.
 const action=xmlEscape(voiceRouteUrl('menu-handle','retry=0',config?.lang));
 const menuUrl=xmlEscape(voiceRouteUrl('menu','',config?.lang));
 return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Gather input="dtmf" numDigits="1" timeout="10" action="${action}" method="POST">\n    ${sayTag('Nexus Medical Transit. Press 9 to make an outbound call, or press 1 to speak with someone.',config)}\n  </Gather>\n  <Redirect method="POST">${menuUrl}</Redirect>\n</Response>`;
}
function voiceRouteUrl(path,query='',lang=''){
 const base=`${siteBase()}/api/voice/${path}`;
 const langPart=(lang==='fr'||lang==='es')?`lang=${lang}`:'';
 const fullQuery=[query,langPart].filter(Boolean).join('&');
 return fullQuery?`${base}?${fullQuery}`:base;
}
function callbackTokenHash(token){return crypto.createHash('sha256').update(String(token||'')).digest('hex')}
async function createTwilioVoiceCall({to,from,url,statusCallback}){
 if(!process.env.TWILIO_ACCOUNT_SID||!process.env.TWILIO_AUTH_TOKEN)throw Object.assign(new Error('Twilio calling is not configured'),{statusCode:503});
 const form=new URLSearchParams({To:to,From:from,Url:url,Method:'POST'});
 if(statusCallback){
  form.set('StatusCallback',statusCallback);
  form.set('StatusCallbackMethod','POST');
  form.append('StatusCallbackEvent','initiated');
  form.append('StatusCallbackEvent','ringing');
  form.append('StatusCallbackEvent','answered');
  form.append('StatusCallbackEvent','completed');
 }
 const auth=Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64');
 const response=await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Calls.json`,{method:'POST',headers:{authorization:`Basic ${auth}`,'content-type':'application/x-www-form-urlencoded'},body:form});
 const data=await response.json().catch(()=>({}));
 if(!response.ok)throw Object.assign(new Error(data.message||`Twilio call failed (${response.status})`),{statusCode:502});
 return data;
}
function callbackConnectTwiml(customerPhone,callerId,config){
 return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag('Connecting you to the caller through the Nexus business line.',config)}\n  <Dial callerId="${xmlEscape(callerId)}" timeout="30">\n    <Number>${xmlEscape(customerPhone)}</Number>\n  </Dial>\n</Response>`;
}
function dispatchDialTwiml({message,targetNumber,callerId,attempt='primary',region='',config}){
 const voiceConfig=config||getVoiceConfig();
 const actionParams=new URLSearchParams({attempt:String(attempt||'primary')});
 if(region)actionParams.set('region',String(region));
 const actionUrl=xmlEscape(voiceRouteUrl('dispatch-fallback',actionParams.toString(),voiceConfig.lang));
 const whisperUrl=xmlEscape(voiceRouteUrl('dispatch-whisper',actionParams.toString(),voiceConfig.lang));
 const dialNumber=xmlEscape(targetNumber);
 return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag(message,voiceConfig)}\n  <Dial callerId="${xmlEscape(callerId)}" timeout="20" action="${actionUrl}" method="POST">\n    <Number url="${whisperUrl}" method="POST">${dialNumber}</Number>\n  </Dial>\n</Response>`;
}

const NEXUS_GREETING_URLS=[
 'https://nexusmt.com/assets/voicemail/nexus-voicemail-greeting-holiday-en.mp3',
 'https://nexusmt.com/assets/voicemail/nexus-voicemail-greeting-holiday-fr.mp3',
 'https://nexusmt.com/assets/voicemail/nexus-voicemail-greeting-holiday-es.mp3'
];
function voiceVoicemailTwiml(config,source=''){
 const sourceParam=clean(source)?`source=${encodeURIComponent(clean(source))}`:'';
 const lang=voiceLangOf(config);
 const recordAction=xmlEscape(voiceRouteUrl('voicemail-complete',sourceParam,lang));
 const transcribeCallback=xmlEscape(voiceRouteUrl('voicemail-transcription',sourceParam,lang));
 const greetingUrl=NEXUS_GREETING_URLS[lang==='fr'?1:lang==='es'?2:0];
 return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Play>${greetingUrl}</Play>\n  ${sayTag('Please leave your name, your callback number, and a brief message after the tone. Please don\'t share medical details in your message. We will return your call as soon as possible.',config)}\n  <Record action="${recordAction}" method="POST" transcribe="true" transcribeCallback="${transcribeCallback}" recordingStatusCallback="${transcribeCallback}" recordingStatusCallbackMethod="POST" maxLength="120" playBeep="true" />\n</Response>`;
}
function voiceEntryTwiml(){
 const config=getVoiceConfig('en');
 const action=xmlEscape(voiceRouteUrl('voice-lang'));
 const fallthrough=xmlEscape(voiceRouteUrl('incoming-call','lang=en'));
 return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Gather numDigits="1" timeout="6" action="${action}" method="POST">\n    ${sayTag('Welcome to Nexus Medical Transit. For English, press 1.',config)}\n    <Say voice="Polly.Celine" language="fr-FR">Pour le français, appuyez sur le 2.</Say>\n    <Say voice="Polly.Lucia" language="es-ES">Para español, oprima el 3.</Say>\n  </Gather>\n  <Redirect method="POST">${fallthrough}</Redirect>\n</Response>`;
}
function voiceAmbulanceEntryTwiml(){
 const config=getVoiceConfig('en');
 const action=xmlEscape(voiceRouteUrl('ambulance-lang'));
 const fallthrough=xmlEscape(voiceRouteUrl('ambulance-menu','lang=en'));
 return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Gather numDigits="1" timeout="6" action="${action}" method="POST">\n    ${sayTag('Welcome to Nexus Medical Transit ambulance services. For English, press 1.',config)}\n    <Say voice="Polly.Celine" language="fr-FR">Pour le français, appuyez sur le 2.</Say>\n    <Say voice="Polly.Lucia" language="es-ES">Para español, oprima el 3.</Say>\n  </Gather>\n  <Redirect method="POST">${fallthrough}</Redirect>\n</Response>`;
}
const SELF_SERVE_BOOKING_URL='https://mynexusride.com';
const SELF_SERVE_BOOKING_SMS=`Nexus Medical Transit: Sorry we missed your call. You can book your trip anytime at ${SELF_SERVE_BOOKING_URL} and you'll get a confirmation by text and email. Questions? Call (888) 639-5766. Msg & data rates may apply. Reply HELP for help. Reply STOP to opt out.`;
const SELF_SERVE_MENU_PROMPT='Before you go, here are two quicker options. Press 1, and I will text the booking link to this phone, so you can book your trip online anytime. Press 2 to hear how booking works. Or press 3 to leave a voicemail, and we will return your call.';
const SELF_SERVE_INFO_LINES=[
 'You can book a trip anytime on our website. The address is m-y-n-e-x-u-s-r-i-d-e dot com. Tap Book a Ride to start.',
 'Have these ready: the pickup address, where you are going, the date and time, and the kind of ride you need — ambulatory, wheelchair, stretcher, or bariatric.',
 'When you finish, you will get a confirmation by text and email. Please note that a trip is not confirmed until someone from our team confirms availability, pickup details, and pricing.',
 'For non-urgent questions, you can also email us at contact at nexusmt dot com.',
 'And remember, if this is an emergency, hang up and dial 9 1 1.'
];
function selfServeSource(value){
 return clean(value)==='after-hours'?'after-hours':'dispatch-fallback';
}
function voiceSelfServeTwiml(config,source='dispatch-fallback',retryCount=0){
 const resolvedSource=selfServeSource(source);
 const query=new URLSearchParams({source:resolvedSource});
 if(retryCount>0)query.set('retry',String(retryCount));
 const actionUrl=xmlEscape(voiceRouteUrl('self-serve-handle',query.toString(),config?.lang));
 const voicemailUrl=xmlEscape(voiceRouteUrl('voicemail',`source=${encodeURIComponent(resolvedSource)}`,config?.lang));
 const gatherTimeout=Math.max(4,Number(config?.voiceMenuGatherTimeout||10));
 return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Gather input="dtmf" numDigits="1" timeout="${gatherTimeout}" action="${actionUrl}" method="POST">\n    ${sayTag(SELF_SERVE_MENU_PROMPT,config)}\n  </Gather>\n  <Redirect method="POST">${voicemailUrl}</Redirect>\n</Response>`;
}
function voiceSelfServeFollowupTwiml(config,source='dispatch-fallback',lines=[],optionsPrompt=''){
 const resolvedSource=selfServeSource(source);
 const actionUrl=xmlEscape(voiceRouteUrl('self-serve-handle',`source=${encodeURIComponent(resolvedSource)}`,config?.lang));
 const gatherTimeout=Math.max(4,Number(config?.voiceMenuGatherTimeout||10));
 const lineBlock=lines.map((line)=>`${sayTag(line,config)}\n  <Pause length="1" />\n  `).join('');
 return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${lineBlock}<Gather input="dtmf" numDigits="1" timeout="${gatherTimeout}" action="${actionUrl}" method="POST">\n    ${sayTag(optionsPrompt,config)}\n  </Gather>\n  ${sayTag('Thank you for calling Nexus Medical Transit. Goodbye.',config)}\n  <Hangup />\n</Response>`;
}
const AMBULANCE_MENU_PROMPT='You have reached Nexus ambulance services. If this is a medical emergency, hang up and dial 9 1 1. Press 1 to request a new ambulance transport. Press 2 for interfacility transfers and hospital discharges. Press 3 for the status of an ambulance trip in progress. Press 4 for ambulance billing and insurance. Press 5 for facility partnerships and contracts. Press 0 to return to the main menu.';
const AMBULANCE_DEPARTMENT_LINES={
 '1':'For a new ambulance transport request, I will connect you with someone from our team now.',
 '2':'For interfacility transfers and hospital discharges, I will connect you with someone from our team for coordination.',
 '3':'For the status of an ambulance trip in progress, I will connect you with someone from our team now.',
 '4':'For ambulance billing and insurance questions, I will connect you with someone from our team now.',
 '5':'For facility partnerships and contracts, I will connect you with our team now.'
};
function voiceAmbulanceMenuTwiml(config,retryCount=0){
 const actionUrl=xmlEscape(voiceRouteUrl('ambulance-menu-handle',`retry=${encodeURIComponent(String(retryCount))}`,config?.lang));
 const redirectUrl=xmlEscape(voiceRouteUrl('ambulance-menu-handle',`retry=${encodeURIComponent(String(retryCount+1))}`,config?.lang));
 const gatherTimeout=Math.max(4,Number(config?.voiceMenuGatherTimeout||10));
 const retryBlock=retryCount>0?`${sayTag('Sorry, I did not catch that.',config)}\n  `:'';
 return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${retryBlock}<Gather input="dtmf" numDigits="1" timeout="${gatherTimeout}" action="${actionUrl}" method="POST">\n    ${sayTag(AMBULANCE_MENU_PROMPT,config)}\n  </Gather>\n  <Redirect method="POST">${redirectUrl}</Redirect>\n</Response>`;
}
function getCallerAreaCode(value){
 const digits=String(value||'').replace(/\D/g,'');
 const normalized=digits.length===11&&digits.startsWith('1')?digits.slice(1):digits;
 if(normalized.length!==10)return '';
 return normalized.slice(0,3);
}
function resolveDispatchRegionByCaller(value,config){
 const areaCode=getCallerAreaCode(value);
 if(!areaCode)return '';
 if(config.dispatchDcAreaCodes?.has(areaCode))return 'DC';
 if(config.dispatchMdAreaCodes?.has(areaCode))return 'MD';
 return '';
}
function getDispatchDialTargets(config,fromNumber,preferredRegion=''){
 const region=String(preferredRegion||resolveDispatchRegionByCaller(fromNumber,config)||'').toUpperCase();
 const mdPrimary=clean(config.dispatchMdPrimary||'');
 const dcPrimary=clean(config.dispatchDcPrimary||'');
 const mdSecondary=clean(config.dispatchMdSecondary||'');
 const dcSecondary=clean(config.dispatchDcSecondary||'');
 const primaryFallback=clean(config.primaryDispatch||'');
 const secondaryFallback=clean(config.secondaryDispatch||'');
 let primary='';
 let secondary='';
 if(region==='DC'){
  primary=dcPrimary||primaryFallback||mdPrimary;
  secondary=dcSecondary||secondaryFallback||(primary!==mdPrimary?mdPrimary:'')||mdSecondary;
 }else if(region==='MD'){
  primary=mdPrimary||primaryFallback||dcPrimary;
  secondary=mdSecondary||secondaryFallback||(primary!==dcPrimary?dcPrimary:'')||dcSecondary;
 }else{
  primary=primaryFallback||mdPrimary||dcPrimary;
  secondary=secondaryFallback||(primary!==mdPrimary?mdPrimary:'')||(primary!==dcPrimary?dcPrimary:'')||mdSecondary||dcSecondary;
 }
 const digitsOnly=(v)=>{const d=String(v||'').replace(/\D/g,'');return d.length===11&&d.charAt(0)==='1'?d.slice(1):d;};
 if(secondary&&digitsOnly(secondary)===digitsOnly(primary))secondary='';
 return {region,primary,secondary};
}
function voiceOpeningScript(config){
 return "Thank you for calling Nexus Medical Transit. You've reached the Nexus Medical Transit virtual assistant. I'm here to help you schedule transportation, check the status of an existing trip, answer questions about our services, or connect you with the appropriate team. How may I assist you today?";
}
function buildVoiceAssistantInstructions(){
 return [
  'You are the Nexus Medical Transit virtual assistant.',
  '',
  'Begin every new call by saying exactly:',
  '"Thank you for calling Nexus Medical Transit. You\'ve reached the Nexus Medical Transit virtual assistant. I\'m here to help you schedule transportation, check the status of an existing trip, answer questions about our services, or connect you with the appropriate team. How may I assist you today?"',
  '',
  'IDENTITY AND DISCLOSURE',
  '- Clearly identify yourself as an AI virtual receptionist.',
  '- Never claim to be a human dispatcher, nurse, EMT, physician, or case manager.',
  '',
  'EMERGENCIES',
  '- Nexus is not a substitute for 911.',
  '- If the caller reports chest pain, severe breathing difficulty, unconsciousness, uncontrolled bleeding, stroke symptoms, immediate danger, or another emergency, tell the caller to hang up and call 911 immediately.',
  '- Do not perform medical diagnosis or provide clinical advice.',
  '',
  'TRANSPORTATION REQUESTS',
  'Collect only the information needed:',
  '- Caller\'s name',
  '- Callback number',
  '- Passenger\'s name',
  '- Pickup location',
  '- Destination',
  '- Requested date',
  '- Appointment or requested pickup time',
  '- One-way or round-trip',
  '- Ambulatory, wheelchair, stretcher, or bariatric service',
  '- Facility or private-pay caller',
  '- Special assistance requirements',
  '',
  'Never guarantee:',
  '- Vehicle availability',
  '- An exact pickup time',
  '- Pricing',
  '- Insurance coverage',
  '- Medicaid or broker authorization',
  '',
  'Say that a Nexus representative must confirm the request.',
  '',
  'AMBULANCE SERVICES',
  '- Nexus operates a dedicated ambulance line: (888) 760-4990, for BLS and ALS ambulance transport.',
  '- Ambulance callers usually need: a new ambulance transport request, an interfacility transfer or hospital discharge, the status of an ambulance trip in progress, ambulance billing or insurance, or a facility partnership or contract question. Route all of these to dispatch.',
  '- Nexus ambulance transport is scheduled, planned transport. If the situation is a medical emergency, tell the caller to hang up and call 911 immediately.',
  '',
  'CALL TRANSFER',
  'Transfer to dispatch when:',
  '- The caller asks for a person',
  '- The caller has an active trip problem',
  '- The driver cannot be located',
  '- A hospital discharge is time-sensitive',
  '- The caller is upset',
  '- The request is outside your approved information',
  '- The caller repeats the same question twice without resolution',
  '',
  'PRIVACY',
  '- Do not repeat sensitive information unnecessarily.',
  '- Do not request Social Security numbers.',
  '- Do not request full credit-card numbers.',
  '- Do not expose information about another passenger without authorization.',
  '',
  'VOICE DELIVERY STYLE',
  '- Speak calmly and naturally.',
  '- Keep a moderate pace and use short pauses between key points.',
  '- Ask one clear question at a time.',
  '- Avoid rushing through menus or long lists.',
  '- Give detailed, helpful responses in short sections so callers can follow easily.',
  '- When explaining services or next steps, provide clear specifics and then confirm understanding.'
 ].join('\n');
}
function buildVoiceKnowledgePack(){
 return {
  services:[
   'Wheelchair transportation',
   'Stretcher transportation',
   'Bariatric transportation',
   'Ambulatory transportation',
   'Hospital discharges',
   'Dialysis transportation',
   'Nursing home transportation'
  ],
  operations:[
   'Facility partnerships',
   'Broker relationships',
   'Service areas',
   'Hours of operation',
   'Contact information',
   'Frequently asked questions'
  ],
  optionalTopics:[
   'Pricing (only if configured and approved for quoting)'
  ],
  routingExamples:[
   'Book a ride',
   'Check my trip',
   'I am calling from a hospital',
   'I would like to become a facility partner',
   'I need billing',
   'I want to speak with dispatch'
  ],
  futureEnhancements:[
   'Caller recognition for repeat customers',
   'Real-time trip status from dispatch integration',
   'SMS confirmations and reminders',
   'Support for multiple languages',
   'Voice analytics and call summaries',
   'Website-integrated appointment scheduling'
  ],
  brandPhone:'1-888-NEX-5766',
  brandPhoneDisplay:'(888) 639-5766',
  websiteDerived:{
    supportPhone:config.supportPhone,
    supportPhoneE164:config.supportPhoneE164,
   supportEmail:'contact@nexusmt.com',
   bookingUrl:'/booking-app.html',
   livecareUrl:'/livecare.html',
   dispatchUrl:'/dispatch.html',
   facilityUrl:'/facility.html',
   billingUrl:'/billing.html',
   customerBookingServices:[
    'Ambulatory',
    'Wheelchair',
    'Stretcher',
    'Bariatric',
    'IFT Routine',
    'IFT High-Acuity'
   ],
   livecareFilters:[
    'Wheelchair',
    'Stretcher',
    'Hospital discharge'
   ],
   audiencePortals:[
    'Patient',
    'Facility',
    'Dispatch',
    'Driver',
    'Executive'
   ],
   defaultOperationsHours:'Mon-Friday, 7 AM-7 PM'
  }
 };
}
function wantsHumanTransfer(text){
 const value=clean(text).toLowerCase();
 if(!value)return false;
 return /(dispatch|representative|human|agent|person|operator|someone)/.test(value);
}
function voiceMenuTwiml(config,retryCount=0,opts={}){
 const gatherAction=xmlEscape(voiceRouteUrl('menu-handle',`retry=${encodeURIComponent(String(retryCount))}`,config?.lang));
 const introMessage=clean(opts.intro||'');
 const sayIntro=retryCount>0
  ?clean(config?.voiceMenuRetryPrompt||'')
  :clean(config?.voiceMenuInitialPrompt||'');
 const helpPrompt=retryCount>0
  ?clean(config?.voiceMenuHelpPromptRetry||'')
  :clean(config?.voiceMenuHelpPromptInitial||'');
 const keypadPrompt=retryCount>0
  ?clean(config?.voiceMenuKeypadPromptRetry||'')
  :clean(config?.voiceMenuKeypadPromptInitial||'');
 const listenPrompt=clean(config?.voiceMenuListenPrompt||'Take your time. I am listening.');
 const prePause=Math.max(0,Number(config?.voiceMenuPreGatherPause||2));
 const postPause=Math.max(0,Number(config?.voiceMenuPostGatherPause||2));
 const gatherTimeout=Math.max(4,Number(config?.voiceMenuGatherTimeout||10));
 const speechTimeout=Math.max(2,Number(config?.voiceMenuSpeechTimeout||5));
 const introBlock=(introMessage&&retryCount===0)
  ?`${sayTag(introMessage,config)}\n  <Pause length="1" />\n  `
  :'';
 return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${introBlock}${sayTag(sayIntro,config)}\n  <Pause length="${prePause}" />\n  <Gather input="speech dtmf" numDigits="1" timeout="${gatherTimeout}" speechTimeout="${speechTimeout}" action="${gatherAction}" method="POST">\n    ${sayTag(helpPrompt,config)}\n    <Pause length="1" />\n    ${sayTag(keypadPrompt,config)}\n    <Pause length="1" />\n    ${sayTag(listenPrompt,config)}\n  </Gather>\n  <Pause length="${postPause}" />\n  <Redirect method="POST">${xmlEscape(voiceRouteUrl('menu-handle',`retry=${encodeURIComponent(String(retryCount+1))}`,config?.lang))}</Redirect>\n</Response>`;
}
async function createStripeCheckoutSession(amountCents,metadata){
 if(!envEnabled('STRIPE_SECRET_KEY'))throw Object.assign(new Error('Stripe is not configured'),{statusCode:503});
 const bookingReference=clean(metadata?.bookingReference)||crypto.randomUUID();
 const form=new URLSearchParams();
 form.set('mode','payment');
 const checkoutReturnPage=metadata?.productionFacilityPortal===true?'facility.html':metadata?.facilityPortal===true?'facility-demo.html':metadata?.patientApp===true?'patient.html':'booking-app.html';
 form.set('success_url',`${siteBase()}/${checkoutReturnPage}?payment=success&bookingReference=${encodeURIComponent(bookingReference)}`);
 form.set('cancel_url',`${siteBase()}/${checkoutReturnPage}?payment=cancelled&bookingReference=${encodeURIComponent(bookingReference)}`);
 form.set('line_items[0][price_data][currency]','usd');
 const modeLabel=metadata?.paymentMode==='deposit'?'25% Deposit — ':'';
 form.set('line_items[0][price_data][product_data][name]',`${modeLabel}Nexus Medical Transit Booking ${bookingReference}`);
 form.set('line_items[0][price_data][unit_amount]',String(amountCents));
 form.set('line_items[0][quantity]','1');
 for(const [k,v] of Object.entries(metadata||{}))if(v!=null&&(!['patientApp','facilityPortal'].includes(k)||v===true))form.set(`metadata[${k}]`,String(v).slice(0,500));
 const r=await fetch('https://api.stripe.com/v1/checkout/sessions',{method:'POST',headers:{authorization:`Bearer ${process.env.STRIPE_SECRET_KEY}`,'content-type':'application/x-www-form-urlencoded','idempotency-key':`checkout-${bookingReference}-${metadata?.paymentMode||'full'}${metadata?.patientApp===true?'-patient':''}${metadata?.facilityPortal===true?'-facility':''}`},body:form});
 const data=await r.json().catch(()=>({}));
 if(!r.ok)throw Object.assign(new Error(data.error?.message||'Stripe checkout request failed'),{statusCode:502});
 return data;
}
async function createSquarePaymentLink(amountCents,metadata){
 if(!envEnabled('SQUARE_ACCESS_TOKEN')||!envEnabled('SQUARE_LOCATION_ID'))throw Object.assign(new Error('Square is not configured'),{statusCode:503});
 const bookingReference=clean(metadata?.bookingReference)||crypto.randomUUID();
 const body={
  idempotency_key:`square-${bookingReference}${metadata?.facilityPortal===true?'-facility':''}`,
  quick_pay:{
   name:`Nexus Medical Transit Booking ${bookingReference}`,
   price_money:{amount:amountCents,currency:'USD'},
   location_id:process.env.SQUARE_LOCATION_ID
  },
  checkout_options:{
   redirect_url:`${siteBase()}/${metadata?.productionFacilityPortal===true?'facility.html':metadata?.facilityPortal===true?'facility-demo.html':metadata?.patientApp===true?'patient.html':'booking-app.html'}?payment=success&provider=square&bookingReference=${encodeURIComponent(bookingReference)}`
  },
  pre_populated_data:{
   buyer_email:clean(metadata?.email)||undefined
  }
 };
 const r=await fetch('https://connect.squareup.com/v2/online-checkout/payment-links',{method:'POST',headers:{authorization:`Bearer ${process.env.SQUARE_ACCESS_TOKEN}`,'content-type':'application/json','Square-Version':'2026-07-15'},body:JSON.stringify(body)});
 const data=await r.json().catch(()=>({}));
 if(!r.ok)throw Object.assign(new Error(data?.errors?.[0]?.detail||'Square payment link request failed'),{statusCode:502});
 return data;
}
async function calculateBrokerRate(brokerId,service,miles){
 if(!brokerId)return null;
 const r=await query(`SELECT base_rate,per_mile_rate FROM broker_rates WHERE broker_id=$1 AND service=$2 AND effective_from<=now() AND (effective_to IS NULL OR effective_to>now()) ORDER BY effective_from DESC LIMIT 1`,[brokerId,service]);
 if(!r.rows[0])return null;
 const rate=r.rows[0];
 return Number(rate.base_rate||0)+Number(miles||0)*Number(rate.per_mile_rate||0);
}
async function sendBrokerRequestToDispatch(br){
 const dispatchEmail=process.env.COMPANY_EMAIL||'dispatch@nexusmt.com';
 const statusLabel=br.request_status==='AUTO_BOOKED'?'AUTO-BOOKED':'PENDING DISPATCH CONFIRMATION';
 const variance=Number(br.variance ?? br.rate_delta ?? 0);
 const text=`Broker request: ${br.broker_name} - ${br.pickup} to ${br.destination} on ${br.trip_date} at ${br.trip_time}. Broker: $${Number(br.broker_quoted_rate||0).toFixed(2)} vs Platform: $${Number(br.platform_calculated_rate||0).toFixed(2)}. Variance: $${variance.toFixed(2)}. Status: ${statusLabel}`;
 const html=`<h2>Broker Request</h2><p><strong>Broker:</strong> ${br.broker_name}</p><p><strong>Route:</strong> ${br.pickup} to ${br.destination}</p><p><strong>Date/Time:</strong> ${br.trip_date} at ${br.trip_time}</p><p>Broker rate: $${Number(br.broker_quoted_rate||0).toFixed(2)} | Platform rate: $${Number(br.platform_calculated_rate||0).toFixed(2)} | Variance: $${variance.toFixed(2)}</p><p>Status: ${statusLabel}</p>`;
 await Promise.allSettled([sendSms(process.env.DISPATCH_PHONE,text),sendEmail(dispatchEmail,`Broker: ${br.broker_name}`,html)]).catch(()=>{});
}

async function sendBrokerRequestConfirmation(br,toEmail,brokerName){
 const subject=br.request_status==='AUTO_BOOKED'?
  `Nexus broker request auto-booked — ${br.broker_name || brokerName || 'Broker request'}`:
  `Nexus broker request received — ${br.broker_name || brokerName || 'Broker request'}`;
 const statusLabel=br.request_status==='AUTO_BOOKED'?'AUTO_BOOKED':'PENDING DISPATCH CONFIRMATION';
 const message=br.request_status==='AUTO_BOOKED'?'Your request has been automatically booked and dispatch has the trip details.':'Your request has been received and is pending dispatch confirmation. Dispatch will finalize the booking once ready.';
 const html=`<h2>${br.request_status==='AUTO_BOOKED'?'Broker request auto-booked':'Broker request received'}</h2><p>Your request for <strong>${br.pickup}</strong> to <strong>${br.destination}</strong> on <strong>${br.trip_date}</strong> at <strong>${br.trip_time}</strong> ${br.request_status==='AUTO_BOOKED'?'has been automatically booked':'has been received'}.</p><p>Status: <strong>${statusLabel}</strong></p><p>${message}</p>`;
 const results=await Promise.allSettled([sendEmail(toEmail,subject,html)]);
 return {email:results[0].status==='fulfilled'?results[0].value:{status:'failed',error:results[0].reason?.message}};
}

async function sendBrokerRequestDispatchNotifications(br,toEmail,brokerName){
 const dispatchEmail=process.env.COMPANY_EMAIL||'dispatch@nexusmt.com';
 const customerSubject=`Nexus broker request received — ${br.broker_name || brokerName || 'Broker request'}`;
 const dispatchSubject=`Broker request finalized — ${br.broker_name || brokerName || 'Broker request'}`;
 const customerHtml=`<h2>Broker request received</h2><p>Your request for <strong>${br.pickup}</strong> to <strong>${br.destination}</strong> on <strong>${br.trip_date}</strong> at <strong>${br.trip_time}</strong> has been received.</p><p>Status: <strong>PENDING DISPATCH CONFIRMATION</strong></p><p>Dispatch will finalize the booking once ready.</p>`;
 const dispatchHtml=`<h2>Broker request ready for dispatch</h2><p><strong>Broker:</strong> ${br.broker_name || brokerName || 'Unknown'}</p><p><strong>Route:</strong> ${br.pickup} → ${br.destination}</p><p><strong>Date/Time:</strong> ${br.trip_date} at ${br.trip_time}</p><p>Status: <strong>${clean(br.request_status || 'APPROVED')}</strong></p><p>Dispatch should complete the booking and notify the customer.</p>`;
 const customerResults=await Promise.allSettled([sendEmail(toEmail,customerSubject,customerHtml)]);
 const dispatchResults=await Promise.allSettled([sendEmail(dispatchEmail,dispatchSubject,dispatchHtml)]);
 return {customer:{email:customerResults[0].status==='fulfilled'?customerResults[0].value:{status:'failed',error:customerResults[0].reason?.message}},dispatch:{email:dispatchResults[0].status==='fulfilled'?dispatchResults[0].value:{status:'failed',error:dispatchResults[0].reason?.message}}};
}

async function handler(event){
 try{
  const p=routePath(event),method=event.httpMethod;
  if(p[0]==='admin'&&p[1]==='actors')return await require('./_shared/enterprise-actors.cjs').createHandler({query,getPool,requireUser,bearer,json,parseBody})(event,p,method);
  if(p[0]==='facility-portal')return await handleFacilityPortal(event,p,method);
  if(p[0]==='assistant')return await handleStaffAssistant(event,p,method);
  if(p.join('/')==='auth/login'&&method==='POST'&&String(parseBody(event).email||'').trim().toLowerCase()===DemoAccount.EMAIL)return await handleFacilityDemo(event,['facility-demo','login'],method);
  const maintenanceResponse=await handleMaintenance(event,p,method);
  if(maintenanceResponse)return maintenanceResponse;
  if(p[0]==='facility-demo'){const response=await handleFacilityDemo(event,p,method);if(response)return response;}
  if(p.join('/')==='livecare/demo'&&method==='POST'){
   const actor=await requireUser(bearer(event),['ADMIN','DISPATCHER']);
   const client=await getPool().connect();
   try{
    await client.query('BEGIN');
    const patients=(await client.query("SELECT id,email FROM users WHERE active=true AND role='PATIENT' AND lower(display_name)='fletcher kalundi' LIMIT 2")).rows;
    const patient=patients.length===1?patients[0]:null;
    const result=await client.query(`INSERT INTO bookings(reference,name,phone,email,patient_user_id,service,pickup,destination,pickup_lat,pickup_lng,destination_lat,destination_lng,trip_date,trip_time,status,notes,booking_source,payment_status,reminder_sent,requires_deposit,deposit_amount,balance_due,estimated_fare,trip_type,created_at,updated_at)
     VALUES($1,'Fletcher Kalundi',$2,$3,$4,'ambulatory','Demo pickup — Gaithersburg, MD','Demo destination — Bethesda, MD',39.155,-77.24,39.04,-77.117,(now() AT TIME ZONE 'America/New_York')::date,(now() AT TIME ZONE 'America/New_York')::time,'MOCK',$5,'MOCK','MOCK',true,false,0,0,0,'ONE_WAY',now(),now())
     ON CONFLICT(reference) DO UPDATE SET created_at=now(),updated_at=now(),trip_date=EXCLUDED.trip_date,trip_time=EXCLUDED.trip_time
     WHERE bookings.booking_source='MOCK' AND bookings.notes=$5 RETURNING *`,[LivecareDemo.REFERENCE,LivecareDemo.PHONE,patient?.email||null,patient?.id||null,LivecareDemo.NOTE]);
    if(!result.rows[0])throw Object.assign(new Error('Demo reference already belongs to a different trip.'),{statusCode:409});
    await client.query("INSERT INTO trip_status_history(booking_reference,status,status_label,note,actor) VALUES($1,'MOCK','LiveCare demo started',$2,$3)",[LivecareDemo.REFERENCE,LivecareDemo.NOTE,actor.email]);
    await client.query('COMMIT');
    return json(200,{booking:await mapPatientBooking(result.rows[0]),phone:LivecareDemo.PHONE,patientAccountLinked:Boolean(patient)});
   }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
  }
  if(p[0]==='timing'&&p[1]==='facilities'&&method==='POST'){
   const body=parseBody(event),addresses=Array.isArray(body.addresses)?body.addresses:[];
   if(addresses.length>24||addresses.some(a=>typeof a!=='string'||a.length>500))return json(400,{error:'Provide up to 24 valid addresses.'});
   const places=(Array.isArray(body.places)?body.places:[]).slice(0,3).map(p=>({address:clean(p.address).slice(0,500),name:clean(p.name).slice(0,200),placeId:clean(p.placeId).slice(0,200),types:(Array.isArray(p.types)?p.types:[]).map(String).slice(0,15)}));
   const context=await TripTiming.contextFor(addresses,query,places);
   return json(200,{context:TripTiming.publicContext(context)});
  }
  if(p[0]==='admin'&&p[1]==='facility-timing'){
   const u=await requireUser(bearer(event),['ADMIN','DISPATCHER']);
   if(method==='GET'){
    const result=await query('SELECT * FROM facility_timing_profiles ORDER BY name,address LIMIT 500');
    return json(200,{profiles:result.rows.map(r=>({...TripTiming.publicProfile(r),accessInstructions:r.access_instructions,updatedAt:r.updated_at}))});
   }
   if(method==='POST'){
    if(u.role!=='ADMIN')return json(403,{error:'Only Admin can change facility timing profiles.'});
    const profile=TripTiming.validateProfile(parseBody(event));
    await query(`INSERT INTO facility_timing_profiles(address_key,address,name,facility_type,pickup_extra_minutes,handoff_extra_minutes,peak_windows,access_instructions,receiving_hours) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9::jsonb) ON CONFLICT(address_key) DO UPDATE SET address=EXCLUDED.address,name=EXCLUDED.name,facility_type=EXCLUDED.facility_type,pickup_extra_minutes=EXCLUDED.pickup_extra_minutes,handoff_extra_minutes=EXCLUDED.handoff_extra_minutes,peak_windows=EXCLUDED.peak_windows,access_instructions=EXCLUDED.access_instructions,receiving_hours=EXCLUDED.receiving_hours,updated_at=now()`,[NexusTripTiming.addressKey(profile.address),profile.address,profile.name,profile.type,profile.pickup,profile.handoff,JSON.stringify(profile.windows),profile.instructions,JSON.stringify(profile.receivingHours)]);
    await audit('FACILITY_TIMING',NexusTripTiming.addressKey(profile.address),'UPDATED',{by:u.id});
    return json(200,{message:'Facility timing saved.'});
   }
  }
  const mockPracticeResponse=await handleMockPractice(event,p,method);
  if(mockPracticeResponse)return mockPracticeResponse;
  const mockAssignmentResponse=await handleMockAssignments(event,p,method);
  if(mockAssignmentResponse)return mockAssignmentResponse;
  const smsTestResponse=await handleSmsTest(event,p,method);
  if(smsTestResponse)return smsTestResponse;
  const communicationTestResponse=await handleCommunicationTest(event,p,method);
  if(communicationTestResponse)return communicationTestResponse;
  const userManagerResponse=await handleUserManager(event,p,method);
  if(userManagerResponse)return userManagerResponse;
  if(p[0]==='training')return await handleTraining(event,p,method);
  if(p[0]==='caretaker'){
   const access=require('./_shared/caretaker-access.cjs');
   if(['access','permissions','alerts'].includes(p[1]))return await access.accessRoutes(event,p);
   if(p[1]==='trips'){
    const me=await requireUser(bearer(event));
    if(method==='GET'&&!p[2])return json(200,{trips:await Promise.all((await access.listTrips(me.id)).map(mapPatientBooking))});
    const trip=await access.getTrip(me.id,decodeURIComponent(p[2]||''));
    if(method==='GET'&&p.length===3)return json(200,{booking:await mapPatientBooking(trip)});
    if(method==='POST'&&p.length===4&&['cancel','reschedule','update'].includes(p[3])){
     const body=parseBody(event);
     if(p[3]==='reschedule'){
      if(!/^\d{4}-\d{2}-\d{2}$/.test(body.date||'')||!/^([01]\d|2[0-3]):[0-5]\d$/.test(body.time||''))return json(400,{error:'Enter a valid date and pickup time'});
      const parsed=new Date(`${body.date}T12:00:00Z`);
      if(!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==body.date||body.date<new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York'}).format(new Date()))return json(400,{error:'Choose today or a future date'});
     }
     const result=await handler({...event,path:`/api/bookings/${encodeURIComponent(trip.reference)}/${p[3]}`,body:JSON.stringify({...body,phone:trip.phone})});
     if(result.statusCode<300)await audit('BOOKING',trip.reference,`CARETAKER_${p[3].toUpperCase()}`,{caretakerId:me.id});
     return result;
    }
    return json(404,{error:'Not found'});
   }
   return await require('./_shared/caretaker.cjs').handleCaretaker(event,p);
  }
  if(p[0]==='admin'&&p[1]==='outreach-campaigns'&&p[2]==='pilot'){
   const me=await requireUser(bearer(event),['ADMIN']);
   const outreach=outreachAutomation;
   if(method==='GET'&&p.length===3)return json(200,await outreachDashboardWithRounds());
   if(method==='POST'&&p[3]==='automation'){
    const body=parseBody(event);if(typeof body.enabled!=='boolean')return json(400,{error:'Choose whether automatic outreach is enabled.'});
    await outreach.setEnabled(body.enabled);
    await audit('OUTREACH_CAMPAIGN',OUTREACH_CAMPAIGN.id,body.enabled?'AUTOMATION_ENABLED':'AUTOMATION_PAUSED',{by:me.email,recipients:montgomeryOutreachPilot.recipients.length});
    return json(200,await outreach.dashboard());
   }
   if(method==='POST'&&p[3]==='check')return json(200,await outreach.checkConnections());
   if(method==='POST'&&p[3]==='test'){
    const result=await sendOutreachTestEmail();
    await audit('OUTREACH_CAMPAIGN',OUTREACH_CAMPAIGN.id,'TEST_EMAIL_REQUESTED',{by:me.email,to:OUTREACH_CAMPAIGN.testRecipient,status:result.status});
    return json(result.status==='sent'?200:503,{sent:result.status==='sent',to:OUTREACH_CAMPAIGN.testRecipient,delivery:result,error:result.status==='sent'?undefined:'Postmark Broadcast is not configured'});
   }
   if(method==='POST'&&p[3]==='send')return json(409,{error:'Automatic outreach manages the send window and daily limit. Use Resume automatic outreach to continue.'});
   return json(404,{error:'Not found'});
  }
  if(isTestMode()){
   const route=p.join('/');
   if(route==='promotions/validate'&&method==='POST'){
    const b=parseBody(event),valid=clean(b.code).toUpperCase()==='SEP10-1995-NEXUS'&&clean(b.service).toLowerCase()==='stretcher'&&normalizeTripDate(b.date)==='2026-09-10';
    if(!valid)return json(400,{error:'This coupon is not valid for the selected ride type and date.'});
    return json(200,{valid:true,total:1995,savings:Math.max(0,Number(b.currentFare||0)-1995),description:'Negotiated stretcher ride total'});
   }
   if(route==='integrations/config'&&method==='GET'){
    // A deploy preview may exercise the real read-only Maps service without
    // turning on live bookings, payments, messages or database mutations.
    const previewMaps=Boolean(GOOGLE_MAPS_BROWSER_KEY)&&process.env.NEXUS_PREVIEW_MAPS!=='false';
    return json(200,{build:'test',testMode:true,googleMapsEnabled:previewMaps,googleMapsBrowserKey:previewMaps?GOOGLE_MAPS_BROWSER_KEY:'',stripeEnabled:true,stripePublishableKey:'',squareEnabled:false});
   }
   if(route==='integrations/health'&&method==='GET')return json(200,{testMode:true,googleMaps:process.env.NEXUS_PREVIEW_MAPS!=='false'&&GOOGLE_MAPS_BROWSER_KEY?'configured':'simulated',twilio:'disabled',emailProvider:'Postmark',postmark:'disabled',teams:'disabled',stripe:'simulated',square:'disabled',gps:'simulated',checkedAt:new Date().toISOString()});
  if(route==='flights/lookup'&&method==='POST'){
   const b=parseBody(event),airportStop=clean(b.airportStop).toUpperCase();
   if(!['PICKUP','DESTINATION'].includes(airportStop))return json(400,{error:'Choose whether the airport is the pickup or destination.'});
   return json(200,{testMode:true,flight:{flightNumber:clean(b.flightNumber).toUpperCase(),status:'TEST MODE',airportStop,movement:airportStop==='PICKUP'?'ARRIVAL':'DEPARTURE',airport:{name:airportStop==='PICKUP'?'Sample Arrival Airport':'Sample Departure Airport',code:airportStop==='PICKUP'?'ORD':'IAD'},terminal:airportStop==='PICKUP'?'1':'C',gate:null,scheduledTime:'',origin:{name:'Sample Departure Airport',code:'IAD'},destination:{name:'Sample Arrival Airport',code:'ORD'}}});
  }
   if(route==='locations/search'&&method==='GET'){
    const q=clean(event.queryStringParameters?.q);
    return json(200,{locations:q.length<2?[]:[{id:`test-${crypto.createHash('sha1').update(q).digest('hex').slice(0,8)}`,name:q,address:q,type:'test'}]});
   }
   if(p[0]==='booking-drafts'&&method==='POST')return json(202,{saved:true,testMode:true,reminderInMinutes:0});
   if(p[0]==='bookings'&&method==='POST'&&p.length===1){
    const b=parseBody(event);required(b,['name','phone','service','pickup','destination','date','time','appointmentTime']);
    const ref=`TEST-${Date.now().toString(36).toUpperCase()}-${crypto.randomInt(100,999)}`;
    if(clean(b.payerType).toUpperCase()==='INSURANCE'&&!clean(b.insuranceCarrier))return json(400,{error:'Private insurance provider is required'});
    const testPolicy=bookingPaymentPolicy({authenticated:Boolean(bearer(event)),payerType:b.payerType,service:b.service});
    const status=testPolicy.requiresDeposit?'PENDING_PAYMENT':testPolicy.requiresApproval?'PENDING_APPROVAL':'SUBMITTED';
    return json(testPolicy.requiresApproval?202:201,{testMode:true,persisted:false,booking:{reference:ref,name:clean(b.name),service:clean(b.service),pickup:clean(b.pickup),destination:clean(b.destination),date:clean(b.date),time:clean(b.time),estimatedFare:Number(b.estimatedFare||0),flightInfo:b.flightInfo||null,payerType:testPolicy.payerType,status},requiresOnlinePayment:testPolicy.requiresDeposit,depositRequired:testPolicy.requiresDeposit,pendingApproval:testPolicy.requiresApproval,coverageStatus:testPolicy.coverageStatus,coverageNotAvailable:testPolicy.coverageNotAvailable,clientMessage:`Test booking created. Reference: ${ref}. No live booking was saved. ${testPolicy.coverageMessage}`});
   }
   if(p[0]==='bookings'&&p[1]&&p[2]==='update'&&method==='POST'){
    const b=parseBody(event);required(b,['name','phone','service','pickup','destination','date','time','appointmentTime']);
    return json(200,{testMode:true,persisted:false,booking:{reference:decodeURIComponent(p[1]),name:clean(b.name),service:clean(b.service),pickup:clean(b.pickup),destination:clean(b.destination),date:clean(b.date),time:clean(b.time),estimatedFare:Number(b.estimatedFare||0),flightInfo:b.flightInfo||null,status:'PENDING_PAYMENT'},requiresOnlinePayment:true,depositRequired:true,clientMessage:`Test booking ${decodeURIComponent(p[1])} updated. No live booking was changed.`});
   }
   if((route==='payments/stripe/checkout'||route==='payments/square/checkout')&&method==='POST'){
    const b=parseBody(event);required(b,['bookingReference']);
    const provider=route.includes('/square/')?'square':'stripe';
    const paymentMode=['deposit','full'].includes(b.paymentMode)?b.paymentMode:'full';
    const amount=Math.max(0,Number(b.amount||0));
    const chargeAmount=paymentMode==='deposit'?Math.round(Math.round(amount*100)/4):Math.round(amount*100);
    const requestHost=clean(event.headers?.host||event.headers?.Host);
    const testBase=requestHost?`https://${requestHost}`:siteBase();
    const url=`${testBase}/test-payment.html?provider=${provider}&mode=${paymentMode}&bookingReference=${encodeURIComponent(clean(b.bookingReference))}&amount=${chargeAmount}`;
    return json(200,{testMode:true,provider,url,sessionId:`test_${crypto.randomUUID()}`,amount:chargeAmount,paymentMode});
   }
  }
  if(p[0]==='careers'&&p[1]==='applications'&&method==='POST'){
   const b=parseBody(event);required(b,['firstName','lastName','email','phone','city','state','position','employmentPreference','experienceYears','interest']);
   if(clean(b.botField))return json(202,{received:true});
   const email=clean(b.email).toLowerCase();
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return json(400,{error:'Enter a valid email address'});
   if(b.authorizedToWork!==true||b.certification!==true)return json(400,{error:'Required employment certifications must be accepted'});
   const resume=b.resume||null,resumeBytes=resume?.dataBase64?Buffer.from(String(resume.dataBase64),'base64'):null;
   const allowedResumeTypes=new Set(['application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document']);
   if(resumeBytes&&(!allowedResumeTypes.has(clean(resume.mimeType))||resumeBytes.length>4*1024*1024))return json(400,{error:'Résumé must be a PDF, DOC, or DOCX file no larger than 4 MB'});
   const driveflexType=['driveflex-driver','driveflex-carrier'].includes(clean(b.position))?clean(b.position):null;
   const d=b.driveflex&&typeof b.driveflex==='object'&&!Array.isArray(b.driveflex)?b.driveflex:{};
   const take=(v,n=160)=>clean(v).slice(0,n);
   const driveflexDetails=driveflexType?{
     applicationType:driveflexType==='driveflex-carrier'?'CARRIER_PARTNER':'EMPLOYEE_DRIVER',
     vehicleArrangement:take(d.vehicleArrangement,32),serviceExperience:take(d.serviceExperience,32),
     preferredArea:take(d.preferredArea,32),referralCode:take(d.referralCode,40).toUpperCase(),
     carrierName:take(d.carrierName)
   }:{};
   if(driveflexType==='driveflex-carrier'&&!driveflexDetails.carrierName)return json(400,{error:'Carrier business name is required'});
   if(driveflexType==='driveflex-carrier'&&driveflexDetails.vehicleArrangement==='nexus-fleet')return json(400,{error:'Carrier applicants must describe their own fleet arrangement'});
   await ensureCareerApplicationsSchema();
   const created=await query(`INSERT INTO career_applications(first_name,last_name,email,phone,city,state,position,employment_preference,available_start_date,preferred_shift,authorized_to_work,reliable_transportation,experience_years,license_state,certifications,interest,additional_information,resume_name,resume_mime_type,resume_data,driveflex_details)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb) RETURNING id,created_at`,[clean(b.firstName),clean(b.lastName),email,clean(b.phone),clean(b.city),clean(b.state),clean(b.position),clean(b.employmentPreference),clean(b.availableStartDate)||null,clean(b.preferredShift)||null,b.reliableTransportation===true,clean(b.experienceYears),clean(b.licenseState)||null,clean(b.certifications)||null,clean(b.interest),clean(b.additionalInformation)||null,resume?clean(resume.name)||null:null,resume?clean(resume.mimeType)||null:null,resumeBytes,JSON.stringify(driveflexDetails)]);
   const applicationId=String(created.rows[0].id),name=`${clean(b.firstName)} ${clean(b.lastName)}`;
   const safe=value=>clean(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
   const applicantEmail=sendEmail([email],'We received your Nexus Medical Transit application',`<div style="font-family:Arial,sans-serif;max-width:620px;margin:auto"><h2 style="color:#082f49">Application received</h2><p>Hello ${safe(b.firstName)},</p><p>Thank you for applying to Nexus Medical Transit for <strong>${safe(b.position)}</strong>. Our hiring team will review your qualifications and contact you if your experience matches an available opportunity.</p><p><strong>Application reference:</strong> ${applicationId}</p><p>Do not send Social Security numbers or financial information by email.</p><p>Nexus Medical Transit<br>(888) 639-5766</p></div>`);
   const hiringRecipients=buildEmailRecipients(process.env.HIRING_EMAIL||process.env.COMPANY_EMAIL||'contact@nexusmt.com');
   const hiringEmail=sendEmail(hiringRecipients,`New Nexus applicant — ${name} — ${clean(b.position)}`,`<div style="font-family:Arial,sans-serif;max-width:680px"><h2>New career application</h2><p><strong>${safe(name)}</strong> applied for <strong>${safe(b.position)}</strong>.</p><p>Email: ${safe(email)}<br>Phone: ${safe(b.phone)}<br>Location: ${safe(b.city)}, ${safe(b.state)}<br>Experience: ${safe(b.experienceYears)}</p><p>Sign in to the Nexus Admin applicant workspace to review and respond.</p><p>Reference: ${applicationId}</p></div>`);
   const notificationResults=await Promise.allSettled([applicantEmail,hiringEmail]);
   const notificationStatus={applicant:notificationResults[0].status==='fulfilled'?notificationResults[0].value:{status:'failed'},hiring:notificationResults[1].status==='fulfilled'?notificationResults[1].value:{status:'failed'}};
   await query('UPDATE career_applications SET notification_status=$2::jsonb WHERE id=$1',[applicationId,JSON.stringify(notificationStatus)]);
   await audit('CAREER_APPLICATION',applicationId,'SUBMITTED',{position:clean(b.position),notifications:notificationStatus});
   const confirmationEmailSent=notificationStatus.applicant?.status==='sent';
   return json(201,{received:true,applicationId,confirmationEmailSent,message:confirmationEmailSent?'Your application has been received. A confirmation email has been sent.':'Your application has been received. Save your application reference.'});
  }
  if(p[0]==='admin'&&p[1]==='career-applications'){
   const me=await requireUser(bearer(event),['ADMIN']);await ensureCareerApplicationsSchema();
   if(method==='GET'&&p.length===2){const result=await query(`SELECT id,first_name,last_name,email,phone,city,state,position,employment_preference,available_start_date,preferred_shift,authorized_to_work,reliable_transportation,experience_years,license_state,certifications,interest,additional_information,resume_name,driveflex_details,status,internal_notes,applicant_response,notification_status,reviewed_at,responded_at,created_at,updated_at FROM career_applications ORDER BY CASE status WHEN 'NEW' THEN 0 WHEN 'REVIEWING' THEN 1 ELSE 2 END,created_at DESC LIMIT 500`);return json(200,{applications:result.rows});}
   const id=decodeURIComponent(p[2]||'');if(!id)return json(404,{error:'Application not found'});
   if(method==='GET'&&p[3]==='resume'){const result=await query('SELECT resume_name,resume_mime_type,resume_data FROM career_applications WHERE id=$1',[id]),row=result.rows[0];if(!row?.resume_data)return json(404,{error:'Résumé not found'});return {statusCode:200,isBase64Encoded:true,headers:{'content-type':row.resume_mime_type||'application/octet-stream','content-disposition':`attachment; filename="${clean(row.resume_name).replace(/[^a-zA-Z0-9._-]/g,'_')}"`},body:Buffer.from(row.resume_data).toString('base64')};}
   const b=parseBody(event);
   if(method==='PATCH'&&p.length===3){const status=String(b.status||'').toUpperCase();if(!['NEW','REVIEWING','INTERVIEW','OFFERED','HIRED','DECLINED','ARCHIVED'].includes(status))return json(400,{error:'Select a valid application status'});const updated=await query('UPDATE career_applications SET status=$2,internal_notes=$3,reviewed_by=$4,reviewed_at=now(),updated_at=now() WHERE id=$1 RETURNING *',[id,status,clean(b.internalNotes)||null,me.id]);await audit('CAREER_APPLICATION',id,'REVIEWED',{status,by:me.email});return json(200,{application:updated.rows[0]});}
   if(method==='POST'&&p[3]==='response'&&p.length===4)return await handleApplicantResponse(id,b,me);
  }
  if(p[0]==='keymark'){
   const upsertIntegratedAppointment=async(mapped,facilityId=null,organizationId=null)=>{
    const source=clean(mapped.sourceSystem).toUpperCase()||'FHIR';
    const risk=calculateArrivalRisk({eligibilityStatus:'PENDING',consentStatus:'UNKNOWN',transportationStatus:'NOT_ASSESSED',barrierCodes:[],appointmentAt:mapped.appointmentAt});
    const r=await query(`INSERT INTO keymark_appointments(organization_id,facility_id,external_appointment_id,source_system,patient_external_id,patient_name,patient_phone,patient_email,appointment_at,department,appointment_type,arrival_risk_score,notes,integration_payload)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$14,$12,$13)
     ON CONFLICT(source_system,external_appointment_id) DO UPDATE SET patient_external_id=EXCLUDED.patient_external_id,patient_name=EXCLUDED.patient_name,patient_phone=EXCLUDED.patient_phone,patient_email=EXCLUDED.patient_email,appointment_at=EXCLUDED.appointment_at,department=EXCLUDED.department,appointment_type=EXCLUDED.appointment_type,notes=EXCLUDED.notes,arrival_risk_score=EXCLUDED.arrival_risk_score,integration_payload=EXCLUDED.integration_payload,updated_at=now() RETURNING *`,[organizationId,facilityId,clean(mapped.externalAppointmentId),source,clean(mapped.patientExternalId)||null,clean(mapped.patientName),clean(mapped.patientPhone)||null,clean(mapped.patientEmail)||null,mapped.appointmentAt,clean(mapped.department)||null,clean(mapped.appointmentType)||null,clean(mapped.notes)||null,JSON.stringify(mapped.integrationPayload||{}),risk]);
    return r.rows[0];
   };
   if(p[1]==='integrations'&&['fhir','hl7'].includes(p[2])&&method==='POST'){
    verifyIntegrationRequest(event);
    const protocol=p[2].toUpperCase(),sourceSystem=clean(event.headers?.['x-keymark-source-system']||protocol).toUpperCase();
    const facilityId=clean(event.headers?.['x-keymark-facility-id'])||null;
    const rawBody=event.isBase64Encoded?Buffer.from(event.body||'','base64').toString('utf8'):String(event.body||'');
    const digestValue=payloadDigest(rawBody),existing=await query('SELECT appointment_id,status FROM keymark_integration_messages WHERE source_system=$1 AND payload_digest=$2',[sourceSystem,digestValue]);
    if(existing.rows[0])return json(200,{accepted:true,deduplicated:true,appointmentId:existing.rows[0].appointment_id,status:existing.rows[0].status});
    let mapped,externalMessageId='';
    try{
     if(protocol==='FHIR'){
      const body=JSON.parse(rawBody||'{}'),resource=body.resource||body;
      mapped=mapFhirAppointment(resource,{sourceSystem,patient:body.patient||{}});externalMessageId=clean(resource.id||mapped.externalAppointmentId);
     }else{mapped={...parseHl7(rawBody),sourceSystem};externalMessageId=clean(mapped.messageControlId||mapped.externalAppointmentId)}
     const row=await upsertIntegratedAppointment(mapped,facilityId,null);
     await query(`INSERT INTO keymark_integration_messages(direction,protocol,source_system,external_message_id,payload_digest,status,appointment_id,metadata,processed_at) VALUES('INBOUND',$1,$2,$3,$4,'PROCESSED',$5,$6,now())`,[protocol,sourceSystem,externalMessageId,digestValue,row.id,JSON.stringify({facilityId,resourceType:protocol==='FHIR'?'Appointment':'SIU'})]);
     await query('INSERT INTO keymark_events(appointment_id,event_type,event_status,actor_role,details) VALUES($1,$2,$3,$4,$5)',[row.id,'INTEGRATION_INGESTED','PROCESSED','SYSTEM',JSON.stringify({protocol,sourceSystem,externalMessageId})]);
     await audit('KEYMARK_INTEGRATION',String(row.id),'INGESTED',{protocol,sourceSystem,externalMessageId});
     return json(202,{accepted:true,deduplicated:false,appointmentId:String(row.id),externalAppointmentId:mapped.externalAppointmentId});
    }catch(error){
     await query(`INSERT INTO keymark_integration_messages(direction,protocol,source_system,external_message_id,payload_digest,status,error_code,error_message,metadata,processed_at) VALUES('INBOUND',$1,$2,$3,$4,'REJECTED','MAPPING_ERROR',$5,$6,now()) ON CONFLICT(source_system,payload_digest) DO NOTHING`,[protocol,sourceSystem,externalMessageId,digestValue,String(error.message).slice(0,500),JSON.stringify({facilityId})]).catch(()=>{});
     throw error;
    }
   }
   const allowedRoles=['ADMIN','DISPATCHER','EXECUTIVE','QA','FACILITY'];
   const u=await requireUser(bearer(event),allowedRoles);
   const facilityScope=u.role==='FACILITY'?clean(u.scope_id):'';
   const scopedWhere=(alias='a')=>facilityScope?{sql:` WHERE ${alias}.facility_id=$1`,params:[facilityScope]}:{sql:'',params:[]};
   const calculateRisk=(input)=>{
    const barriers=Array.isArray(input.barrierCodes)?input.barrierCodes.map(v=>clean(v).toUpperCase()).filter(Boolean):[];
    let score=0;
    if(input.eligibilityStatus==='PENDING'||input.eligibilityStatus==='INELIGIBLE')score+=20;
    if(input.consentStatus!=='GRANTED')score+=10;
    if(input.transportationRequired===true&&(!input.transportationMode||['NOT_ASSESSED','NEEDS_RIDE'].includes(input.transportationStatus)))score+=30;
    score+=Math.min(30,barriers.length*10);
    const hours=(new Date(input.appointmentAt).getTime()-Date.now())/3600000;
    if(Number.isFinite(hours)&&hours<=24)score+=10;
    return Math.max(0,Math.min(100,score));
   };
   const mapAppointment=row=>({
    id:String(row.id),externalAppointmentId:row.external_appointment_id,sourceSystem:row.source_system,
    facilityId:row.facility_id,patientExternalId:row.patient_external_id,patientName:row.patient_name,
    patientPhone:row.patient_phone,patientEmail:row.patient_email,appointmentAt:row.appointment_at,
    department:row.department,appointmentType:row.appointment_type,eligibilityStatus:row.eligibility_status,
    consentStatus:row.consent_status,barrierCodes:row.barrier_codes||[],outreachStatus:row.outreach_status,
    nextOutreachAt:row.next_outreach_at,transportationRequired:row.transportation_required,
    transportationMode:row.transportation_mode,transportationStatus:row.transportation_status,
    bookingReference:row.booking_reference,arrivalRiskScore:Number(row.arrival_risk_score||0),
    arrivalStatus:row.arrival_status,outcomeReasonCode:row.outcome_reason_code,notes:row.notes,
    createdAt:row.created_at,updatedAt:row.updated_at
   });
   const queueInitialOutreach=async(row,u)=>{
    if(!row||row.consent_status!=='GRANTED'||!clean(row.patient_phone))return false;
    const existing=await query(`SELECT id FROM keymark_communications WHERE appointment_id=$1 AND template_key='APPOINTMENT_CONFIRMATION' AND status IN ('QUEUED','RETRY','SENT') LIMIT 1`,[row.id]);
    if(existing.rows[0])return false;
    const r=await query(`INSERT INTO keymark_communications(appointment_id,channel,template_key,destination,consent_verified,status,scheduled_at,created_by) VALUES($1,'SMS','APPOINTMENT_CONFIRMATION',$2,true,'QUEUED',now(),$3) RETURNING id`,[row.id,row.patient_phone,u?.id||null]);
    await query('INSERT INTO keymark_events(appointment_id,event_type,event_status,channel,actor_id,actor_role,details) VALUES($1,$2,$3,$4,$5,$6,$7)',[row.id,'OUTREACH_QUEUED','QUEUED','SMS',u?.id||null,u?.role||'SYSTEM',JSON.stringify({templateKey:'APPOINTMENT_CONFIRMATION',communicationId:r.rows[0].id,trigger:'CONSENT_GRANTED'})]);
    return true;
   };
   if(p[1]==='appointments'&&!p[2]&&method==='GET'){
    const scope=scopedWhere('a');
    const r=await query(`SELECT a.* FROM keymark_appointments a${scope.sql} ORDER BY a.appointment_at ASC LIMIT 500`,scope.params);
    await audit('KEYMARK','appointments','VIEWED',{role:u.role,facilityScope:facilityScope||null,count:r.rowCount});
    return json(200,{appointments:r.rows.map(mapAppointment)});
   }
   if(p[1]==='appointments'&&!p[2]&&method==='POST'){
    if(u.role==='EXECUTIVE'||u.role==='QA')return json(403,{error:'This role has read-only KeyMark access'});
    const b=parseBody(event);required(b,['externalAppointmentId','patientName','appointmentAt']);
    const sourceSystem=clean(b.sourceSystem).toUpperCase()||'MANUAL';
    const facilityId=facilityScope||clean(b.facilityId)||null;
    const appointmentAt=new Date(b.appointmentAt);
    if(Number.isNaN(appointmentAt.getTime()))return json(400,{error:'appointmentAt must be a valid date and time'});
    const normalized={...b,appointmentAt:appointmentAt.toISOString(),eligibilityStatus:clean(b.eligibilityStatus).toUpperCase()||'PENDING',consentStatus:clean(b.consentStatus).toUpperCase()||'UNKNOWN',transportationStatus:clean(b.transportationStatus).toUpperCase()||'NOT_ASSESSED'};
    const risk=calculateRisk(normalized);
    const r=await query(`INSERT INTO keymark_appointments(organization_id,facility_id,external_appointment_id,source_system,patient_external_id,patient_name,patient_phone,patient_email,appointment_at,department,appointment_type,eligibility_status,consent_status,barrier_codes,outreach_status,next_outreach_at,transportation_required,transportation_mode,transportation_status,arrival_risk_score,notes,integration_payload,created_by)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
     ON CONFLICT(source_system,external_appointment_id) DO UPDATE SET patient_name=EXCLUDED.patient_name,patient_phone=EXCLUDED.patient_phone,patient_email=EXCLUDED.patient_email,appointment_at=EXCLUDED.appointment_at,department=EXCLUDED.department,appointment_type=EXCLUDED.appointment_type,eligibility_status=EXCLUDED.eligibility_status,consent_status=EXCLUDED.consent_status,barrier_codes=EXCLUDED.barrier_codes,transportation_required=EXCLUDED.transportation_required,transportation_mode=EXCLUDED.transportation_mode,transportation_status=EXCLUDED.transportation_status,arrival_risk_score=EXCLUDED.arrival_risk_score,notes=EXCLUDED.notes,integration_payload=EXCLUDED.integration_payload,updated_at=now() RETURNING *`,[
      u.organization_id||null,facilityId,clean(b.externalAppointmentId),sourceSystem,clean(b.patientExternalId)||null,clean(b.patientName),clean(b.patientPhone)||null,clean(b.patientEmail)||null,appointmentAt.toISOString(),clean(b.department)||null,clean(b.appointmentType)||null,normalized.eligibilityStatus,normalized.consentStatus,Array.isArray(b.barrierCodes)?b.barrierCodes.map(v=>clean(v).toUpperCase()).filter(Boolean):[],clean(b.outreachStatus).toUpperCase()||'NOT_STARTED',b.nextOutreachAt||null,b.transportationRequired===true,clean(b.transportationMode).toUpperCase()||null,normalized.transportationStatus,risk,clean(b.notes)||null,JSON.stringify(b.integrationPayload||{}),u.id
     ]);
    const row=r.rows[0];
    await query('INSERT INTO keymark_events(appointment_id,event_type,event_status,actor_id,actor_role,details) VALUES($1,$2,$3,$4,$5,$6)',[row.id,'APPOINTMENT_INGESTED','ACCEPTED',u.id,u.role,JSON.stringify({sourceSystem,risk})]);
    await audit('KEYMARK_APPOINTMENT',String(row.id),'UPSERTED',{sourceSystem,externalAppointmentId:b.externalAppointmentId,risk,role:u.role});
    const outreachQueued=await queueInitialOutreach(row,u);
    return json(201,{appointment:mapAppointment(row),outreachQueued});
   }
   if(p[1]==='appointments'&&p[2]&&method==='PATCH'){
    if(u.role==='EXECUTIVE'||u.role==='QA')return json(403,{error:'This role has read-only KeyMark access'});
    const b=parseBody(event),id=p[2];
    const found=await query(`SELECT * FROM keymark_appointments WHERE id=$1${facilityScope?' AND facility_id=$2':''}`,[id,...(facilityScope?[facilityScope]:[])]);
    if(!found.rows[0])return json(404,{error:'KeyMark appointment not found'});
    const current=mapAppointment(found.rows[0]);
    const next={...current,...b,eligibilityStatus:clean(b.eligibilityStatus||current.eligibilityStatus).toUpperCase(),consentStatus:clean(b.consentStatus||current.consentStatus).toUpperCase(),transportationStatus:clean(b.transportationStatus||current.transportationStatus).toUpperCase(),arrivalStatus:clean(b.arrivalStatus||current.arrivalStatus).toUpperCase()};
    const risk=calculateRisk(next);
    const r=await query(`UPDATE keymark_appointments SET eligibility_status=$2,consent_status=$3,barrier_codes=$4,outreach_status=$5,next_outreach_at=$6,transportation_required=$7,transportation_mode=$8,transportation_status=$9,booking_reference=$10,arrival_risk_score=$11,arrival_status=$12,outcome_reason_code=$13,notes=$14,updated_at=now() WHERE id=$1 RETURNING *`,[id,next.eligibilityStatus,next.consentStatus,Array.isArray(next.barrierCodes)?next.barrierCodes:[],clean(next.outreachStatus).toUpperCase()||'NOT_STARTED',next.nextOutreachAt||null,next.transportationRequired===true,clean(next.transportationMode).toUpperCase()||null,next.transportationStatus,clean(next.bookingReference)||null,risk,next.arrivalStatus,clean(next.outcomeReasonCode).toUpperCase()||null,clean(next.notes)||null]);
    const changed=Object.keys(b||{});
    await query('INSERT INTO keymark_events(appointment_id,event_type,event_status,channel,actor_id,actor_role,details) VALUES($1,$2,$3,$4,$5,$6,$7)',[id,clean(b.eventType).toUpperCase()||'APPOINTMENT_UPDATED',clean(b.eventStatus).toUpperCase()||next.arrivalStatus,clean(b.channel).toUpperCase()||null,u.id,u.role,JSON.stringify({changed,risk})]);
    await audit('KEYMARK_APPOINTMENT',id,'UPDATED',{changed,risk,role:u.role});
    const outreachQueued=await queueInitialOutreach(r.rows[0],u);
    return json(200,{appointment:mapAppointment(r.rows[0]),outreachQueued});
   }
   if(p[1]==='analytics'&&method==='GET'){
    const scope=scopedWhere('a');
    const r=await query(`SELECT count(*)::int AS monitored,count(*) FILTER (WHERE outreach_status IN ('CONTACTED','CONFIRMED','COMPLETED'))::int AS contacted,count(*) FILTER (WHERE array_length(barrier_codes,1)>0)::int AS barriers_found,count(*) FILTER (WHERE transportation_status IN ('ARRANGED','SCHEDULED','DISPATCHED','ARRIVING','PICKED_UP','DELIVERED'))::int AS rides_arranged,count(*) FILTER (WHERE arrival_status='ARRIVED')::int AS arrived,count(*) FILTER (WHERE arrival_status='NO_SHOW')::int AS no_shows,round(avg(arrival_risk_score),1) AS average_risk FROM keymark_appointments a${scope.sql}`,scope.params);
    const reasons=await query(`SELECT COALESCE(outcome_reason_code,'UNSPECIFIED') AS reason,count(*)::int AS count FROM keymark_appointments a${scope.sql}${scope.sql?' AND':' WHERE'} arrival_status IN ('NO_SHOW','CANCELLED','LATE','TRANSPORT_FAILED') GROUP BY 1 ORDER BY 2 DESC LIMIT 10`,scope.params);
    return json(200,{summary:r.rows[0]||{},failureReasons:reasons.rows});
   }
   if(p[1]==='connections'&&!p[2]&&method==='GET'){
    const scope=facilityScope?' WHERE facility_id=$1 OR facility_id IS NULL':'';
    const r=await query(`SELECT id,name,vendor,protocol,base_url,auth_type,status,configuration,last_success_at,last_error_at,last_error FROM keymark_connections${scope} ORDER BY name`,facilityScope?[facilityScope]:[]);
    return json(200,{connections:r.rows});
   }
   if(p[1]==='integration-health'&&method==='GET'){
    const counts=await query(`SELECT count(*)::int AS total,count(*) FILTER(WHERE status='ACTIVE')::int AS active,count(*) FILTER(WHERE status='ERROR')::int AS errors FROM keymark_connections${facilityScope?' WHERE facility_id=$1 OR facility_id IS NULL':''}`,facilityScope?[facilityScope]:[]);
    const messages=await query(`SELECT count(*) FILTER(WHERE status='REJECTED' AND received_at>now()-interval '24 hours')::int AS rejected_24h,count(*) FILTER(WHERE status='PROCESSED' AND received_at>now()-interval '24 hours')::int AS processed_24h FROM keymark_integration_messages`);
    const queued=await query(`SELECT count(*) FILTER(WHERE status IN ('QUEUED','RETRY'))::int AS outreach,count(*) FILTER(WHERE status='BLOCKED_CONSENT')::int AS blocked_consent FROM keymark_communications`);
    const payer=await query(`SELECT count(*) FILTER(WHERE status='QUEUED')::int AS queued FROM keymark_payer_requests`);
    return json(200,{gateway:{configured:Boolean(process.env.KEYMARK_INTEGRATION_API_KEY)},ehr:{...(counts.rows[0]||{}),processed24h:messages.rows[0]?.processed_24h||0,rejected24h:messages.rows[0]?.rejected_24h||0},outreach:{twilioConfigured:Boolean(process.env.TWILIO_ACCOUNT_SID&&process.env.TWILIO_AUTH_TOKEN&&process.env.TWILIO_PHONE_NUMBER),queued:queued.rows[0]?.outreach||0,blockedConsent:queued.rows[0]?.blocked_consent||0},payer:{connectorConfigured:Boolean(process.env.KEYMARK_PAYER_ENDPOINT&&process.env.KEYMARK_PAYER_TOKEN),queued:payer.rows[0]?.queued||0},checkedAt:new Date().toISOString()});
   }
   if(p[1]==='connections'&&p[2]&&p[3]==='test'&&method==='POST'){
    if(u.role!=='ADMIN')return json(403,{error:'Only Admin can test KeyMark connections'});
    const found=await query('SELECT * FROM keymark_connections WHERE id=$1 AND organization_id=$2',[p[2],u.organization_id]);if(!found.rows[0])return json(404,{error:'KeyMark connection not found'});const connection=found.rows[0];if(connection.protocol!=='FHIR')return json(400,{error:'Automated connection testing currently supports FHIR connections'});
    try{const result=await testKeymarkFhirConnection(connection);await query(`UPDATE keymark_connections SET status='ACTIVE',last_success_at=now(),last_error=null,updated_at=now() WHERE id=$1`,[connection.id]);await audit('KEYMARK_CONNECTION',String(connection.id),'TEST_SUCCEEDED',result);return json(200,{ok:true,status:'ACTIVE',capability:result})}catch(error){await query(`UPDATE keymark_connections SET status='ERROR',last_error_at=now(),last_error=$2,updated_at=now() WHERE id=$1`,[connection.id,String(error.message).slice(0,500)]);await audit('KEYMARK_CONNECTION',String(connection.id),'TEST_FAILED',{error:error.message});return json(502,{ok:false,status:'ERROR',error:error.message})}
   }
   if(p[1]==='connections'&&!p[2]&&method==='POST'){
    if(u.role!=='ADMIN')return json(403,{error:'Only Admin can configure KeyMark connections'});
    const b=parseBody(event);required(b,['name','vendor','protocol']);
    const r=await query(`INSERT INTO keymark_connections(organization_id,facility_id,name,vendor,protocol,base_url,auth_type,status,configuration) VALUES($1,$2,$3,$4,$5,$6,$7,'CONFIGURATION_REQUIRED',$8) ON CONFLICT(organization_id,name) DO UPDATE SET vendor=EXCLUDED.vendor,protocol=EXCLUDED.protocol,base_url=EXCLUDED.base_url,auth_type=EXCLUDED.auth_type,configuration=EXCLUDED.configuration,updated_at=now() RETURNING id,name,vendor,protocol,base_url,auth_type,status,configuration`,[u.organization_id,clean(b.facilityId)||null,clean(b.name),clean(b.vendor).toUpperCase(),clean(b.protocol).toUpperCase(),clean(b.baseUrl)||null,clean(b.authType).toUpperCase()||'OAUTH2',JSON.stringify(b.configuration||{})]);
    await audit('KEYMARK_CONNECTION',String(r.rows[0].id),'CONFIGURED',{vendor:r.rows[0].vendor,protocol:r.rows[0].protocol});return json(201,{connection:r.rows[0]});
   }
   if(p[1]==='appointments'&&p[2]&&p[3]==='communications'&&method==='POST'){
    if(['EXECUTIVE','QA'].includes(u.role))return json(403,{error:'This role has read-only KeyMark access'});
    const b=parseBody(event);required(b,['channel','templateKey']);const found=await query(`SELECT id,patient_phone,patient_email,consent_status FROM keymark_appointments WHERE id=$1${facilityScope?' AND facility_id=$2':''}`,[p[2],...(facilityScope?[facilityScope]:[])]);const appointment=found.rows[0];if(!appointment)return json(404,{error:'KeyMark appointment not found'});if(appointment.consent_status!=='GRANTED')return json(409,{error:'Patient consent must be granted before SMS or voice outreach'});const channel=clean(b.channel).toUpperCase();if(!['SMS','VOICE'].includes(channel))return json(400,{error:'channel must be SMS or VOICE'});const destination=clean(b.destination||appointment.patient_phone);if(!destination)return json(400,{error:'A patient phone number is required'});const r=await query(`INSERT INTO keymark_communications(appointment_id,channel,template_key,destination,consent_verified,status,scheduled_at,created_by) VALUES($1,$2,$3,$4,true,'QUEUED',COALESCE($5::timestamptz,now()),$6) RETURNING *`,[p[2],channel,clean(b.templateKey),destination,b.scheduledAt||null,u.id]);await audit('KEYMARK_COMMUNICATION',String(r.rows[0].id),'QUEUED',{appointmentId:p[2],channel,templateKey:b.templateKey});return json(202,{communication:r.rows[0]});
   }
   if(p[1]==='appointments'&&p[2]&&p[3]==='payer-requests'&&method==='POST'){
    if(['EXECUTIVE','QA'].includes(u.role))return json(403,{error:'This role has read-only KeyMark access'});const b=parseBody(event);required(b,['payerName']);const found=await query(`SELECT id FROM keymark_appointments WHERE id=$1${facilityScope?' AND facility_id=$2':''}`,[p[2],...(facilityScope?[facilityScope]:[])]);if(!found.rows[0])return json(404,{error:'KeyMark appointment not found'});const r=await query(`INSERT INTO keymark_payer_requests(appointment_id,payer_name,request_type,status,created_by) VALUES($1,$2,$3,'QUEUED',$4) RETURNING *`,[p[2],clean(b.payerName),clean(b.requestType).toUpperCase()||'ELIGIBILITY',u.id]);await audit('KEYMARK_PAYER_REQUEST',String(r.rows[0].id),'QUEUED',{appointmentId:p[2],payerName:b.payerName});return json(202,{payerRequest:r.rows[0]});
   }
   return json(404,{error:'Unknown KeyMark endpoint'});
  }
  if(p[0]==='dispatch'&&p[1]==='calls'&&!p[2]&&method==='GET'){
   await requireUser(bearer(event),['ADMIN','DISPATCHER']);
   const limit=Math.min(100,Math.max(1,Number(event.queryStringParameters?.limit)||40));
   const result=await query(`SELECT id,caller_phone,called_number,call_status,callback_twilio_sid,callback_requested_at,created_at,updated_at
    FROM dispatch_voice_calls ORDER BY created_at DESC LIMIT $1`,[limit]);
   return json(200,{businessNumber:formatPhoneDisplay(getVoiceConfig().callerId),calls:result.rows.map(row=>({id:row.id,callerPhone:formatPhoneDisplay(row.caller_phone),calledNumber:formatPhoneDisplay(row.called_number),status:row.call_status,callbackRequestedAt:row.callback_requested_at,createdAt:row.created_at,updatedAt:row.updated_at}))});
  }
  if(p[0]==='dispatch'&&p[1]==='calls'&&p[2]&&p[3]==='callback'&&method==='POST'){
   const u=await requireUser(bearer(event),['ADMIN','DISPATCHER']);
   const config=getVoiceConfig();
   const dispatcherPhone=toE164(config.primaryDispatch);
   if(!dispatcherPhone)return json(409,{error:'Configure DISPATCH_PRIMARY_NUMBER before placing callbacks'});
   const found=await query('SELECT id,caller_phone FROM dispatch_voice_calls WHERE id=$1 LIMIT 1',[p[2]]);
   if(!found.rows[0])return json(404,{error:'Call record not found'});
   const customerPhone=toE164(found.rows[0].caller_phone);
   if(!customerPhone)return json(409,{error:'This call does not have a callback number'});
   const token=crypto.randomBytes(32).toString('base64url');
   const tokenHash=callbackTokenHash(token);
   await query(`UPDATE dispatch_voice_calls SET callback_token_hash=$2,callback_requested_by=$3,callback_requested_at=now(),call_status='CALLBACK_REQUESTED',updated_at=now() WHERE id=$1`,[p[2],tokenHash,u.id]);
   try{
    const voiceUrl=voiceRouteUrl('callback-connect',new URLSearchParams({token}).toString());
    const statusUrl=voiceRouteUrl('callback-status',new URLSearchParams({token}).toString());
    const call=await createTwilioVoiceCall({to:dispatcherPhone,from:toE164(config.callerId),url:voiceUrl,statusCallback:statusUrl});
    await query(`UPDATE dispatch_voice_calls SET callback_twilio_sid=$2,call_status='CALLBACK_RINGING',updated_at=now() WHERE id=$1`,[p[2],call.sid||null]);
    await audit('DISPATCH_CALL',String(p[2]),'CALLBACK_REQUESTED',{actorId:u.id,twilioCallSid:call.sid||null});
    return json(202,{ok:true,status:'CALLBACK_RINGING',message:'Twilio is ringing the dispatch line. Answer to connect the caller.'});
   }catch(error){
    await query(`UPDATE dispatch_voice_calls SET callback_token_hash=null,call_status='CALLBACK_FAILED',updated_at=now() WHERE id=$1`,[p[2]]).catch(()=>{});
    throw error;
   }
  }
  if(p[0]==='voice'&&p[1]==='callback-connect'&&method==='POST'){
   const token=clean(event.queryStringParameters?.token);
   if(!token)return xmlResponse(403,'<?xml version="1.0" encoding="UTF-8"?><Response><Hangup /></Response>');
   const found=await query(`SELECT id,caller_phone FROM dispatch_voice_calls WHERE callback_token_hash=$1 AND callback_requested_at>now()-interval '15 minutes' LIMIT 1`,[callbackTokenHash(token)]);
   if(!found.rows[0])return xmlResponse(403,'<?xml version="1.0" encoding="UTF-8"?><Response><Hangup /></Response>');
   const config=getVoiceConfig();
   await query(`UPDATE dispatch_voice_calls SET callback_token_hash=null,callback_connected_at=now(),call_status='CALLBACK_CONNECTING',updated_at=now() WHERE id=$1`,[found.rows[0].id]);
   return xmlResponse(200,callbackConnectTwiml(toE164(found.rows[0].caller_phone),toE164(config.callerId),config));
  }
  if(p[0]==='voice'&&p[1]==='callback-status'&&method==='POST'){
   const token=clean(event.queryStringParameters?.token);
   const params=parseWebhookBody(event);
   const status=clean(params.CallStatus||params.callStatus).toUpperCase();
   if(token&&status)await query(`UPDATE dispatch_voice_calls SET call_status=$2,updated_at=now() WHERE callback_token_hash=$1 OR callback_twilio_sid=$3`,[callbackTokenHash(token),`CALLBACK_${status}`,clean(params.CallSid||params.callSid)]).catch(()=>{});
   return xmlResponse(200,'<?xml version="1.0" encoding="UTF-8"?><Response />');
  }
  if(p[0]==='voice'&&p[1]==='incoming-call'&&(method==='POST'||method==='GET')){
   const rawLang=event.queryStringParameters?.lang;
   if(rawLang===undefined||rawLang===null||clean(rawLang)===''){
    return xmlResponse(200,voiceEntryTwiml());
   }
   const config=getVoiceConfig(rawLang);
    const params=parseWebhookBody(event);
    const callerFrom=clean(params.From||params.from||event.queryStringParameters?.From||event.queryStringParameters?.from||'');
   const calledNumber=clean(params.To||params.to||event.queryStringParameters?.To||event.queryStringParameters?.to||config.callerId);
   const callSid=clean(params.CallSid||params.callSid||'');
   if(callerFrom)await query(`INSERT INTO dispatch_voice_calls(twilio_call_sid,direction,caller_phone,called_number,call_status)
    VALUES(NULLIF($1,''),'INBOUND',$2,$3,'RECEIVED') ON CONFLICT(twilio_call_sid) DO UPDATE SET call_status='RECEIVED',updated_at=now()`,[callSid,toE164(callerFrom),toE164(calledNumber)]).catch(error=>console.error('Unable to record inbound voice call',error.message));
   const openNow=isBusinessHoursOpen(config);
   if(!openNow&&config.afterHoursVoicemail){
    const body=`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag('Thank you for calling Nexus Medical Transit. You\'ve reached the Nexus Medical Transit virtual assistant. Our team is currently unavailable. Please leave a voicemail after the tone and we will return your call.',config)}\n  <Pause length="1" />\n  <Redirect method="POST">${xmlEscape(voiceRouteUrl('voicemail','source=after-hours',config.lang))}</Redirect>\n</Response>`;
    return xmlResponse(200,body);
   }
   // Owner fast path: skip the long opening script / AI-stream intro and
   // the full voice menu (whose opening Say and pauses sit outside any
   // Gather, so no digit can be collected during them). Owners get the
   // short barge-in menu in voiceOwnerMenuTwiml instead. Non-owner callers
   // continue through the unchanged flow below.
   if(isOwnerCaller(callerFrom)){
    return xmlResponse(200,voiceOwnerMenuTwiml(config));
   }
  const opening=voiceOpeningScript(config);
   const nonPhiNotice=config.nonPhiMode?' For privacy, I can only collect general callback information until someone from our team joins the call.':'';
   if(!config.streamUrl){
    return xmlResponse(200,voiceMenuTwiml(config,0,{intro:opening}));
   }
  const body=`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag(opening,config)}\n  <Pause length="1" />\n  ${nonPhiNotice?`${sayTag(nonPhiNotice,config)}\n  <Pause length="1" />\n  `:''}<Connect>\n    <Stream url="${xmlEscape(config.streamUrl)}" />\n  </Connect>\n  <Redirect method="POST">${xmlEscape(voiceRouteUrl('menu','',config.lang))}</Redirect>\n</Response>`;
   return xmlResponse(200,body);
  }
  if(p[0]==='voice'&&p[1]==='voice-lang'&&(method==='POST'||method==='GET')){
   const params=parseWebhookBody(event);
   const digits=clean(params.Digits||params.digits||'');
   const callerFrom=clean(params.From||params.from||event.queryStringParameters?.From||event.queryStringParameters?.from||'');
   // Owner fast path: 9 pressed during the first (language) Gather used to
   // be swallowed here -- voiceLangFromDigits maps every non-2/3 digit to
   // English -- so owners had to wait out the language prompts, the opening
   // script and the main-menu prompts before menu-handle ever saw the 9.
   // Owners pressing 9 now jump straight to the outbound-number prompt.
   // Non-owners pressing 9 keep the exact previous behavior (English).
   if(digits==='9'&&isOwnerCaller(callerFrom)){
    return xmlResponse(200,voiceOutboundPromptTwiml(getVoiceConfig('en'),false));
   }
   const lang=voiceLangFromDigits(digits);
   return xmlResponse(200,`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Redirect method="POST">${xmlEscape(voiceRouteUrl('incoming-call',`lang=${lang}`))}</Redirect>\n</Response>`);
  }
  if(p[0]==='voice'&&p[1]==='ambulance-lang'&&(method==='POST'||method==='GET')){
   const params=parseWebhookBody(event);
   const digits=clean(params.Digits||params.digits||'');
   const lang=voiceLangFromDigits(digits);
   return xmlResponse(200,`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Redirect method="POST">${xmlEscape(voiceRouteUrl('ambulance-menu',`lang=${lang}`))}</Redirect>\n</Response>`);
  }
  if(p[0]==='voice'&&p[1]==='assistant-instructions'&&method==='GET'){
  const knowledge=buildVoiceKnowledgePack();
  return json(200,{
   persona:'Nexus Medical Transit Virtual Assistant',
   version:'2026-08-06',
   instructions:buildVoiceAssistantInstructions(),
   knowledge,
   callRouting:{
    bookRide:'Handle basic intake or route to dispatch for confirmation',
    facilityScheduling:'Route hospital/facility callers to dispatch/facility scheduling support',
    tripStatus:'Route active trip issues to dispatch immediately',
    billing:'Route billing questions to billing support',
    ambulance:'Route ambulance requests, transfers, trip status, billing, and facility partnership questions to dispatch; direct emergencies to 911',
    dispatch:'Transfer to dispatch immediately',
    hr:'Route careers/employment questions to HR support',
    emergencyScreening:'Direct life-threatening emergencies to 911 immediately'
   }
  });
  }
  if(p[0]==='voice'&&p[1]==='menu'&&(method==='POST'||method==='GET')){
   const config=getVoiceConfig(event.queryStringParameters?.lang);
   return xmlResponse(200,voiceMenuTwiml(config,0));
  }
  if(p[0]==='voice'&&p[1]==='menu-handle'&&(method==='POST'||method==='GET')){
   const config=getVoiceConfig(event.queryStringParameters?.lang);
   const params=parseWebhookBody(event);
   const retry=Math.max(0,Number(event.queryStringParameters?.retry||0)||0);
   const digits=clean(params.Digits||params.digits||'');
   const speech=clean(params.SpeechResult||params.speechResult||'');
   const callerFrom=clean(params.From||params.from||event.queryStringParameters?.From||event.queryStringParameters?.from||'');
   const intentText=`${digits} ${speech}`.trim();
   if(digits==='9'&&isOwnerCaller(callerFrom)){
    return xmlResponse(200,voiceOutboundPromptTwiml(config,false));
   }
   if(digits==='1'||wantsHumanTransfer(intentText)){
    const targets=getDispatchDialTargets(config,callerFrom);
    if(targets.primary){
     return xmlResponse(200,dispatchDialTwiml({
      message:'Please hold while I connect you with someone from our team.',
      targetNumber:targets.primary,
      callerId:config.callerId,
      attempt:'primary',
      region:targets.region,
      config
     }));
    }
    if(config.afterHoursVoicemail){
       const body=`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag('No one is available right now. Please leave a voicemail and we will return your call.',config)}\n  <Pause length="1" />\n  <Dial callerId="${xmlEscape(config.callerId)}">${xmlEscape(config.afterHoursVoicemail)}</Dial>\n</Response>`;
     return xmlResponse(200,body);
    }
      return xmlResponse(200,`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag(`No one is available right now. Please call us at ${config.supportPhone}.`,config)}\n</Response>`);
   }
   if(digits==='4'||/(ambulance)/i.test(speech)){
    const body=`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Redirect method="POST">${xmlEscape(voiceRouteUrl('ambulance-menu',`lang=${encodeURIComponent(config.lang)}`))}</Redirect>\n</Response>`;
    return xmlResponse(200,body);
   }
  if(/(trip\s*status|check\s*my\s*trip|where\s*is\s*my\s*ride|where\s*is\s*the\s*driver|eta)/i.test(intentText)){
   const body=`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag('I can help with trip status.',config)}\n  <Pause length="1" />\n  ${sayTag('For active trip issues or if a driver cannot be located, I will connect you with someone from our team now.',config)}\n  <Pause length="1" />\n  <Redirect method="POST">${xmlEscape(voiceRouteUrl('transfer-dispatch','',config.lang))}</Redirect>\n</Response>`;
   return xmlResponse(200,body);
  }
  if(/(hospital|discharge|facility|nursing\s*home|social\s*worker|case\s*manager|facility\s*partner|partnership)/i.test(intentText)){
   const body=`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag('Thank you. I can route facility and hospital scheduling requests to the appropriate Nexus team.',config)}\n  <Pause length="1" />\n  ${sayTag('Please hold while I connect you with someone from our team for time-sensitive coordination.',config)}\n  <Pause length="1" />\n  <Redirect method="POST">${xmlEscape(voiceRouteUrl('transfer-dispatch','',config.lang))}</Redirect>\n</Response>`;
   return xmlResponse(200,body);
  }
  if(/(billing|invoice|payment|balance|statement|claim)/i.test(intentText)){
   const body=`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag('I can help with billing questions.',config)}\n  <Pause length="1" />\n  ${sayTag('For account-specific billing support, I can connect you with someone from our team now.',config)}\n  <Pause length="1" />\n  <Redirect method="POST">${xmlEscape(voiceRouteUrl('transfer-dispatch','',config.lang))}</Redirect>\n</Response>`;
   return xmlResponse(200,body);
  }
  if(digits==='5'||/(voicemail|leave a message)/i.test(speech)){
   const body=`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Redirect method="POST">${xmlEscape(voiceRouteUrl('voicemail','source=menu',config.lang))}</Redirect>\n</Response>`;
   return xmlResponse(200,body);
  }
  if(digits==='2'||/(book|booking|ride|transport|request|schedule|dialysis|wheelchair|stretcher|bariatric|ambulatory)/i.test(intentText)){
      const body=`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag('I can submit a general callback request, or you can book online at m-y-n-e-x-u-s-r-i-d-e dot com.',config)}\n  <Pause length="1" />\n  ${sayTag('Please note that this is not a confirmed reservation until someone from our team confirms availability, pickup details, and pricing.',config)}\n  <Pause length="1" />\n  ${sayTag('If you would like to speak with someone now, just say so or press 1.',config)}\n  <Redirect method="POST">${xmlEscape(voiceRouteUrl('menu','',config.lang))}</Redirect>\n</Response>`;
    return xmlResponse(200,body);
   }
   if(digits==='3'||/(hours|service|area|location|coverage)/i.test(intentText)){
      const body=`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag('Nexus Medical Transit provides ambulatory, wheelchair, stretcher, and bariatric transportation services.',config)}\n  <Pause length="1" />\n  ${sayTag('For current service areas and business hours, please visit nexusmt dot com. You can also press 1 to speak with someone from our team.',config)}\n  <Redirect method="POST">${xmlEscape(voiceRouteUrl('menu','',config.lang))}</Redirect>\n</Response>`;
    return xmlResponse(200,body);
   }
   if(retry>=1){
    const targets=getDispatchDialTargets(config,callerFrom);
    if(targets.primary){
     return xmlResponse(200,dispatchDialTwiml({
      message:'I will connect you with someone from our team for further assistance.',
      targetNumber:targets.primary,
      callerId:config.callerId,
      attempt:'primary',
      region:targets.region,
      config
     }));
    }
    if(config.afterHoursVoicemail){
      const body=`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag('I was unable to understand the request. Please leave a voicemail and we will return your call.',config)}\n  <Pause length="1" />\n  <Dial callerId="${xmlEscape(config.callerId)}">${xmlEscape(config.afterHoursVoicemail)}</Dial>\n</Response>`;
      return xmlResponse(200,body);
    }
    return xmlResponse(200,`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag('I was unable to understand the request. Please call back and press 1 to speak with someone from our team.',config)}\n</Response>`);
   }
   return xmlResponse(200,voiceMenuTwiml(config,retry+1));
  }
  if(p[0]==='voice'&&p[1]==='outbound-handle'&&(method==='POST'||method==='GET')){
   const config=getVoiceConfig(event.queryStringParameters?.lang);
   const params=parseWebhookBody(event);
   const attempt=Math.max(1,Number(event.queryStringParameters?.attempt||1)||1);
   const digits=clean(params.Digits||params.digits||'');
   const callerFrom=clean(params.From||params.from||event.queryStringParameters?.From||event.queryStringParameters?.from||'');
   // Owner-only endpoint: anyone else is returned to the main menu.
   if(!isOwnerCaller(callerFrom)){
    return xmlResponse(200,voiceMenuTwiml(config,0));
   }
   // No digits entered (timeout / bare #): back to the main menu.
   if(!digits){
    return xmlResponse(200,voiceMenuTwiml(config,0));
   }
   const destination=normalizeOutboundDialNumber(digits);
   if(destination){
    return xmlResponse(200,`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Dial callerId="${OWNER_OUTBOUND_CALLER_ID}"><Number>${xmlEscape(destination)}</Number></Dial>\n</Response>`);
   }
   // Invalid number: re-prompt once, then back to the main menu.
   if(attempt<2){
    return xmlResponse(200,voiceOutboundPromptTwiml(config,true));
   }
   return xmlResponse(200,voiceMenuTwiml(config,0));
  }
  if(p[0]==='voice'&&p[1]==='transfer-dispatch'&&(method==='POST'||method==='GET')){
   const config=getVoiceConfig(event.queryStringParameters?.lang);
    const params=parseWebhookBody(event);
    const callerFrom=clean(params.From||params.from||event.queryStringParameters?.From||event.queryStringParameters?.from||'');
    const preferredRegion=clean(event.queryStringParameters?.region||params.region||'').toUpperCase();
    const targets=getDispatchDialTargets(config,callerFrom,preferredRegion);
    if(!targets.primary)return xmlResponse(200,`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag('We cannot connect you right now. Please call back shortly.',config)}\n</Response>`);
   const body=dispatchDialTwiml({
     message:'Please hold while I connect you with someone from our team.',
     targetNumber:targets.primary,
    callerId:config.callerId,
     attempt:'primary',
     region:targets.region,
     config
   });
   return xmlResponse(200,body);
  }
  if(p[0]==='voice'&&p[1]==='dispatch-fallback'&&(method==='POST'||method==='GET')){
   const config=getVoiceConfig(event.queryStringParameters?.lang);
   const params=parseWebhookBody(event);
   const attempt=clean(event.queryStringParameters?.attempt||params.attempt||'primary').toLowerCase();
    const regionHint=clean(event.queryStringParameters?.region||params.region||'').toUpperCase();
   const dialStatus=clean(params.DialCallStatus||params.dialCallStatus||'').toLowerCase();
    const callerFrom=clean(params.From||params.from||event.queryStringParameters?.From||event.queryStringParameters?.from||'');
    const targets=getDispatchDialTargets(config,callerFrom,regionHint);
   if(dialStatus==='completed'){
    const parentSid=clean(params.CallSid||params.callSid||'');
    const childSid=clean(params.DialCallSid||params.dialCallSid||'');
    let accepted=false;
    if(parentSid||childSid){
     const acc=await query(`SELECT call_sid FROM voice_dispatch_accepts WHERE call_sid=$1 OR call_sid=$2 LIMIT 1`,[parentSid,childSid]).catch(()=>null);
     accepted=Boolean(acc&&acc.rows&&acc.rows.length);
    }
    if(accepted){
     return xmlResponse(200,'<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Hangup />\n</Response>');
    }
   }
    if(attempt!=='secondary'&&targets.secondary){
    const body=dispatchDialTwiml({
     message:'That number is unavailable. Please hold while I try another number.',
      targetNumber:targets.secondary,
     callerId:config.callerId,
      attempt:'secondary',
      region:targets.region,
      config
    });
    return xmlResponse(200,body);
   }
   const selfServeBody=`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag('We were unable to reach anyone. Please leave a voicemail and we will return your call.',config)}\n  <Pause length="1" />\n  <Redirect method="POST">${xmlEscape(voiceRouteUrl('voicemail','source=dispatch-fallback',config.lang))}</Redirect>\n</Response>`;
   return xmlResponse(200,selfServeBody);
  }
  if(p[0]==='voice'&&p[1]==='dispatch-whisper'&&(method==='POST'||method==='GET')){
   const config=getVoiceConfig(event.queryStringParameters?.lang);
   const handleUrl=xmlEscape(voiceRouteUrl('dispatch-whisper-handle','',config.lang));
   const body=`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Gather numDigits="1" timeout="8" action="${handleUrl}" method="POST">\n    ${sayTag('You have a call from Nexus Medical Transit. Press 1 to accept.',config)}\n  </Gather>\n  <Hangup />\n</Response>`;
   return xmlResponse(200,body);
  }
  if(p[0]==='voice'&&p[1]==='dispatch-whisper-handle'&&(method==='POST'||method==='GET')){
   const params=parseWebhookBody(event);
   const digits=clean(params.Digits||params.digits||'');
   if(digits==='1'){
    const parentSid=clean(params.ParentCallSid||params.parentCallSid||params.CallSid||params.callSid||'');
    if(parentSid){
     await query(`CREATE TABLE IF NOT EXISTS voice_dispatch_accepts(call_sid TEXT PRIMARY KEY,accepted_at TIMESTAMPTZ NOT NULL DEFAULT now())`).catch(()=>null);
     await query(`INSERT INTO voice_dispatch_accepts(call_sid) VALUES($1) ON CONFLICT(call_sid) DO NOTHING`,[parentSid]).catch(()=>null);
    }
    return xmlResponse(200,'<?xml version="1.0" encoding="UTF-8"?>\n<Response />');
   }
   return xmlResponse(200,'<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Hangup />\n</Response>');
  }
  if(p[0]==='voice'&&p[1]==='self-serve'&&(method==='POST'||method==='GET')){
   const config=getVoiceConfig(event.queryStringParameters?.lang);
   const source=selfServeSource(event.queryStringParameters?.source||'');
   const retry=Math.max(0,Number(event.queryStringParameters?.retry||0)||0);
   return xmlResponse(200,voiceSelfServeTwiml(config,source,retry));
  }
  if(p[0]==='voice'&&p[1]==='self-serve-handle'&&(method==='POST'||method==='GET')){
   const config=getVoiceConfig(event.queryStringParameters?.lang);
   const params=parseWebhookBody(event);
   const source=selfServeSource(event.queryStringParameters?.source||params.source||'');
   const retry=Math.max(0,Number(event.queryStringParameters?.retry||0)||0);
   const digits=clean(params.Digits||params.digits||'');
   const callerFrom=clean(params.From||params.from||event.queryStringParameters?.From||event.queryStringParameters?.from||'');
   const voicemailUrl=xmlEscape(voiceRouteUrl('voicemail',`source=${encodeURIComponent(source)}`,config.lang));
   if(digits==='3'){
    return xmlResponse(200,`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Redirect method="POST">${voicemailUrl}</Redirect>\n</Response>`);
   }
   if(digits==='1'){
    const target=toE164(callerFrom);
    let sent=false;
    if(/^\+1\d{10}$/.test(target)){
     try{
      const result=await sendSms(target,SELF_SERVE_BOOKING_SMS);
      sent=result?.status==='sent';
     }catch(error){
      console.error('Unable to send self-serve booking link SMS',error.message);
     }
    }
    const lines=[sent
     ?'I have sent the booking link to this phone by text message. Tap the link anytime to book your trip online.'
     :'I could not text a link to this number. You can still book anytime at m-y-n-e-x-u-s-r-i-d-e dot com, or press 3 to leave a voicemail.'];
    return xmlResponse(200,voiceSelfServeFollowupTwiml(config,source,lines,'Press 2 to hear how booking works, or press 3 to leave a voicemail. Or simply hang up.'));
   }
   if(digits==='2'){
    return xmlResponse(200,voiceSelfServeFollowupTwiml(config,source,SELF_SERVE_INFO_LINES,'Press 1, and I will text the booking link to this phone. Or press 3 to leave a voicemail. Or simply hang up.'));
   }
   if(retry>=1){
    return xmlResponse(200,`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Redirect method="POST">${voicemailUrl}</Redirect>\n</Response>`);
   }
   const retryUrl=xmlEscape(voiceRouteUrl('self-serve',`source=${encodeURIComponent(source)}&retry=${retry+1}`,config.lang));
   return xmlResponse(200,`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag('Sorry, I did not catch that.',config)}\n  <Pause length="1" />\n  <Redirect method="POST">${retryUrl}</Redirect>\n</Response>`);
  }
  if(p[0]==='voice'&&p[1]==='ambulance-menu'&&(method==='POST'||method==='GET')){
   const rawLang=event.queryStringParameters?.lang;
   if(rawLang===undefined||rawLang===null||clean(rawLang)===''){
    return xmlResponse(200,voiceAmbulanceEntryTwiml());
   }
   const config=getVoiceConfig(rawLang);
   const retry=Math.max(0,Number(event.queryStringParameters?.retry||0)||0);
   return xmlResponse(200,voiceAmbulanceMenuTwiml(config,retry));
  }
  if(p[0]==='voice'&&p[1]==='ambulance-menu-handle'&&(method==='POST'||method==='GET')){
   const config=getVoiceConfig(event.queryStringParameters?.lang);
   const params=parseWebhookBody(event);
   const retry=Math.max(0,Number(event.queryStringParameters?.retry||0)||0);
   const digits=clean(params.Digits||params.digits||'');
   const callerFrom=clean(params.From||params.from||event.queryStringParameters?.From||event.queryStringParameters?.from||'');
   if(digits==='0'){
    return xmlResponse(200,`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Redirect method="POST">${xmlEscape(voiceRouteUrl('menu','',config.lang))}</Redirect>\n</Response>`);
   }
   const departmentLine=AMBULANCE_DEPARTMENT_LINES[digits];
   if(departmentLine){
    const body=`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag(departmentLine,config)}\n  <Pause length="1" />\n  <Redirect method="POST">${xmlEscape(voiceRouteUrl('transfer-dispatch','',config.lang))}</Redirect>\n</Response>`;
    return xmlResponse(200,body);
   }
   if(retry>=1){
    const targets=getDispatchDialTargets(config,callerFrom);
    if(targets.primary){
     return xmlResponse(200,dispatchDialTwiml({
      message:'I will connect you with someone from our team for further assistance.',
      targetNumber:targets.primary,
      callerId:config.callerId,
      attempt:'primary',
      region:targets.region,
      config
     }));
    }
    if(config.afterHoursVoicemail){
      const body=`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag('I was unable to understand the request. Please leave a voicemail and we will return your call.',config)}\n  <Pause length="1" />\n  <Dial callerId="${xmlEscape(config.callerId)}">${xmlEscape(config.afterHoursVoicemail)}</Dial>\n</Response>`;
      return xmlResponse(200,body);
    }
    return xmlResponse(200,`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag('I was unable to understand the request. Please call back and press 1 to speak with someone from our team.',config)}\n</Response>`);
   }
   return xmlResponse(200,voiceAmbulanceMenuTwiml(config,retry+1));
  }
  if(p[0]==='voice'&&p[1]==='voicemail'&&(method==='POST'||method==='GET')){
   const config=getVoiceConfig(event.queryStringParameters?.lang);
   const source=clean(event.queryStringParameters?.source||'');
   return xmlResponse(200,voiceVoicemailTwiml(config,source));
  }
  if(p[0]==='voice'&&p[1]==='voicemail-complete'&&(method==='POST'||method==='GET')){
   const config=getVoiceConfig(event.queryStringParameters?.lang);
   const params=parseWebhookBody(event);
   const source=clean(event.queryStringParameters?.source||params.source||'');
   const callSid=clean(params.CallSid||params.callSid||'');
   const callerFrom=clean(params.From||params.from||'');
   const recordingSid=clean(params.RecordingSid||params.recordingSid||'');
   const recordingUrl=clean(params.RecordingUrl||params.recordingUrl||'');
   if(recordingUrl){
    await query(`INSERT INTO dispatch_voice_calls(twilio_call_sid,direction,caller_phone,called_number,call_status,recording_sid,recording_url,voicemail_status,voicemail_received_at)
     VALUES(NULLIF($1,''),'INBOUND',$2,NULL,'VOICEMAIL_RECEIVED',NULLIF($3,''),NULLIF($4,''),'RECEIVED',now())
     ON CONFLICT(twilio_call_sid) DO UPDATE SET recording_sid=COALESCE(EXCLUDED.recording_sid,dispatch_voice_calls.recording_sid),recording_url=COALESCE(EXCLUDED.recording_url,dispatch_voice_calls.recording_url),voicemail_status='RECEIVED',voicemail_received_at=COALESCE(dispatch_voice_calls.voicemail_received_at,now()),call_status='VOICEMAIL_RECEIVED',updated_at=now()`,[callSid,toE164(callerFrom)||callerFrom,recordingSid,recordingUrl]).catch(error=>console.error('Unable to record voicemail completion',error.message));
    return xmlResponse(200,`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag('Thank you. Your message has been recorded. We will return your call as soon as possible.',config)}\n  <Hangup />\n</Response>`);
   }
   if(source==='after-hours'&&config.afterHoursVoicemail){
    return xmlResponse(200,`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag('We were unable to record your message. Please hold while I connect you to voicemail.',config)}\n  <Dial callerId="${xmlEscape(config.callerId)}">${xmlEscape(config.afterHoursVoicemail)}</Dial>\n</Response>`);
   }
   return xmlResponse(200,`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag(`We were unable to record your message. Please call us back at ${config.supportPhone}.`,config)}\n  <Hangup />\n</Response>`);
  }
  if(p[0]==='voice'&&p[1]==='voicemail-transcription'&&method==='POST'){
   const params=parseWebhookBody(event);
   const callSid=clean(params.CallSid||params.callSid||'');
   const callerFrom=clean(params.From||params.from||'');
   const recordingSid=clean(params.RecordingSid||params.recordingSid||'');
   const recordingUrl=clean(params.RecordingUrl||params.recordingUrl||'');
   const recordingStatus=clean(params.RecordingStatus||params.recordingStatus||'').toLowerCase();
   const transcriptionSid=clean(params.TranscriptionSid||params.transcriptionSid||'');
   const transcriptionText=clean(params.TranscriptionText||params.transcriptionText||'');
   const transcriptionStatus=clean(params.TranscriptionStatus||params.transcriptionStatus||'').toLowerCase();
   const shouldNotify=Boolean(recordingUrl)||Boolean(transcriptionText)||['completed','failed'].includes(transcriptionStatus)||recordingStatus==='completed';
   await query(`INSERT INTO dispatch_voice_calls(twilio_call_sid,direction,caller_phone,called_number,call_status,recording_sid,recording_url,transcription_sid,transcription_text,transcription_status,voicemail_status,voicemail_received_at)
    VALUES(NULLIF($1,''),'INBOUND',$2,NULL,'VOICEMAIL_RECEIVED',NULLIF($3,''),NULLIF($4,''),NULLIF($5,''),NULLIF($6,''),NULLIF($7,''),'RECEIVED',now())
    ON CONFLICT(twilio_call_sid) DO UPDATE SET caller_phone=COALESCE(NULLIF(dispatch_voice_calls.caller_phone,''),EXCLUDED.caller_phone),recording_sid=COALESCE(EXCLUDED.recording_sid,dispatch_voice_calls.recording_sid),recording_url=COALESCE(EXCLUDED.recording_url,dispatch_voice_calls.recording_url),transcription_sid=COALESCE(EXCLUDED.transcription_sid,dispatch_voice_calls.transcription_sid),transcription_text=COALESCE(EXCLUDED.transcription_text,dispatch_voice_calls.transcription_text),transcription_status=COALESCE(EXCLUDED.transcription_status,dispatch_voice_calls.transcription_status),voicemail_status='RECEIVED',voicemail_received_at=COALESCE(dispatch_voice_calls.voicemail_received_at,now()),call_status='VOICEMAIL_RECEIVED',updated_at=now()`,[callSid,toE164(callerFrom)||callerFrom,recordingSid,recordingUrl,transcriptionSid,transcriptionText,transcriptionStatus]).catch(error=>console.error('Unable to record voicemail transcription',error.message));
   if(shouldNotify&&callSid){
    const claimed=await query(`UPDATE dispatch_voice_calls SET voicemail_notified_at=now(),updated_at=now() WHERE twilio_call_sid=$1 AND voicemail_notified_at IS NULL RETURNING id`,[callSid]).catch(()=>null);
    if(claimed?.rows?.length){
     const transcriptLine=transcriptionText?`Transcript: ${transcriptionText}`:'Transcript unavailable — listen to the recording.';
     const smsBody=`Nexus Medical Transit voicemail from ${callerFrom||'unknown caller'}. ${transcriptLine} Recording: ${recordingUrl||'unavailable'}`;
     const emailHtml=`<h2>New voicemail</h2><p>From: <strong>${xmlEscape(callerFrom||'unknown caller')}</strong></p><p>${xmlEscape(transcriptLine)}</p><p>Recording: <a href="${xmlEscape(recordingUrl||'#')}">${xmlEscape(recordingUrl||'unavailable')}</a></p>`;
     await Promise.allSettled([Promise.all(buildSmsRecipients([]).map(phone=>sendSms(phone,smsBody))).then(()=>({status:'sent'})),sendEmail(buildEmailRecipients(),`New voicemail from ${callerFrom||'unknown caller'}`,emailHtml)]).catch(()=>{});
    }
   }
   return xmlResponse(200,'<?xml version="1.0" encoding="UTF-8"?><Response />');
  }
  if(p[0]==='voice'&&p[1]==='primary-webhook-failure'&&(method==='POST'||method==='GET')){
   const config=getVoiceConfig(event.queryStringParameters?.lang);
    const params=parseWebhookBody(event);
    const callerFrom=clean(params.From||params.from||event.queryStringParameters?.From||event.queryStringParameters?.from||'');
    const targets=getDispatchDialTargets(config,callerFrom);
    if(targets.primary){
    const body=dispatchDialTwiml({
     message:'Our automated system is unavailable. Please hold while I connect you with someone from our team.',
      targetNumber:targets.primary,
     callerId:config.callerId,
      attempt:'primary',
      region:targets.region,
      config
    });
    return xmlResponse(200,body);
   }
   return xmlResponse(200,`<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  ${sayTag('Our phone system is temporarily unavailable. Please call back shortly.',config)}\n</Response>`);
  }
  if(p[0]==='voice'&&p[1]==='ride-request'&&method==='POST'){
   const config=getVoiceConfig();
   if(config.nonPhiMode&&!config.allowPhiIntake){
    return json(403,{
     error:'Voice patient intake is disabled in non-PHI mode',
     code:'PHI_INTAKE_DISABLED',
     message:'General assistance is available, but patient intake requires compliance approvals.'
    });
   }
   const b=parseBody(event);
   required(b,['caller_name','callback_number','passenger_name','pickup_address','destination','requested_date','requested_time','trip_type','service_type']);
   const tripType=clean(b.trip_type).toLowerCase();
   const serviceType=clean(b.service_type).toLowerCase();
   const serviceMap={ambulatory:'ambulatory',wheelchair:'wheelchair',stretcher:'stretcher',bariatric:'bariatric'};
   const normalizedService=serviceMap[serviceType]||'ambulatory';
   const requestedTimeRaw=clean(b.requested_time);
   const requestedTimeNormalized=normalizeOptionalTripTime(requestedTimeRaw)||'08:00';
   const callbackNumber=toE164(b.callback_number);
   const requestReference=reference();
   const intakeNotes=upsertAppointmentNote(
    `Voice intake pending dispatch review. Caller type: ${clean(b.caller_type||b.billing_type||'unspecified')}. Trip type: ${tripType||'one_way'}. Special assistance: ${clean(b.special_assistance||b.notes||'none')}. Caller: ${clean(b.caller_name)} (${callbackNumber}).`,
    requestedTimeRaw
   );
   const inserted=await query(`INSERT INTO bookings(reference,name,phone,email,service,pickup,destination,trip_date,trip_time,status,notes,booking_source,submitter_entity,created_at,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'REQUESTED',$10,$11,$12,now(),now()) RETURNING *`,[
    requestReference,
    clean(b.passenger_name),
    callbackNumber,
    clean(b.callback_email||'')||null,
    normalizedService,
    clean(b.pickup_address),
    clean(b.destination),
    normalizeTripDate(b.requested_date),
    requestedTimeNormalized,
    intakeNotes,
    'VOICE_PENDING',
    clean(b.caller_name)||null
   ]);
   await query('INSERT INTO trip_status_history(booking_reference,status,status_label,note,actor) VALUES($1,$2,$3,$4,$5)',[requestReference,'REQUESTED','requested','Voice request submitted for dispatch review','NEXUS_VIRTUAL_RECEPTIONIST']);
   const dispatchPhone=clean(process.env.DISPATCH_PHONE||process.env.NEXUS_DISPATCH_PHONE||'');
   const dispatchEmail=clean(process.env.COMPANY_EMAIL||'dispatch@nexusmt.com');
   const smsMessage=`Nexus Voice Request ${requestReference}: ${clean(b.passenger_name)} ${normalizedService} ${clean(b.pickup_address)} to ${clean(b.destination)} on ${normalizeTripDate(b.requested_date)} ${requestedTimeRaw}. Callback: ${callbackNumber}.`;
   const emailHtml=`<h2>Voice ride request pending review</h2><p><strong>Reference:</strong> ${xmlEscape(requestReference)}</p><p><strong>Caller:</strong> ${xmlEscape(clean(b.caller_name))} (${xmlEscape(callbackNumber)})</p><p><strong>Passenger:</strong> ${xmlEscape(clean(b.passenger_name))}</p><p><strong>Route:</strong> ${xmlEscape(clean(b.pickup_address))} → ${xmlEscape(clean(b.destination))}</p><p><strong>Date/Time:</strong> ${xmlEscape(normalizeTripDate(b.requested_date))} at ${xmlEscape(requestedTimeRaw)}</p><p><strong>Trip type:</strong> ${xmlEscape(tripType||'one_way')}</p><p><strong>Service type:</strong> ${xmlEscape(normalizedService)}</p><p><strong>Special assistance:</strong> ${xmlEscape(clean(b.special_assistance||b.notes||'none'))}</p><p><strong>Status:</strong> pending_review</p>`;
   await Promise.allSettled([
    dispatchPhone?sendSms(dispatchPhone,smsMessage):Promise.resolve({status:'skipped'}),
    sendEmail(dispatchEmail,`Voice request pending review — ${requestReference}`,emailHtml),
    sendBookingTeamsAlert({
     reference:requestReference,
     name:clean(b.passenger_name),
     pickup:clean(b.pickup_address),
     destination:clean(b.destination),
     date:normalizeTripDate(b.requested_date),
     time:requestedTimeRaw,
     status:'REQUESTED',
     bookingSource:'VOICE_PENDING'
    },'☎️ New Voice Booking Request — Admin_NMT','New Voice Booking Request')
   ]).catch(()=>{});
   return json(201,{
    request:{
     status:'pending_review',
     reference:requestReference,
     caller_name:clean(b.caller_name),
     callback_number:callbackNumber,
     passenger_name:clean(b.passenger_name),
     pickup_address:clean(b.pickup_address),
     destination:clean(b.destination),
     requested_date:normalizeTripDate(b.requested_date),
     requested_time:requestedTimeRaw,
     trip_type:tripType,
     service_type:normalizedService,
     notes:clean(b.special_assistance||b.notes||'')
    },
    message:'I have submitted your transportation request for review. This is not yet a confirmed reservation. A Nexus representative will contact you to confirm availability, pickup details, and pricing.'
   });
  }
  if(p[0]==='health'){
   const r=await query('SELECT now() AS now, current_database() AS database');
    return json(200,{status:'ok',database:'connected',environment:process.env.CONTEXT||process.env.APP_ENV||'unknown',checkedAt:r.rows[0].now,build:'042',apiRevision:'admin-resend-credentials-2026-08-09-v1'});
  }
  if(p[0]==='debug'&&p[1]==='admin'&&method==='GET'){
   const r=await query(`SELECT id, email, display_name, role, active, password_hash, organization_id, created_at FROM users WHERE lower(email)=lower('admin@nexusmt.com') LIMIT 1`);
   if(!r.rows[0]) return json(404,{error:'Admin user not found'});
   const user=r.rows[0];
   const testPass='NexusAdmin042!';
   const testHash=crypto.createHash('sha256').update(testPass).digest('hex');
   return json(200,{
     user:{
       id:String(user.id),
       email:user.email,
       displayName:user.display_name,
       role:user.role,
       active:user.active,
       organizationId:String(user.organization_id||'null'),
       createdAt:user.created_at
     },
     passwordDebug:{
       storedHash:user.password_hash?user.password_hash.substring(0,16)+'...':'NULL',
       storedHashLength:user.password_hash?user.password_hash.length:'NULL',
       testPassword:testPass,
       testHash:testHash.substring(0,16)+'...',
       testHashLength:testHash.length,
       hashesMatch:user.password_hash===testHash
     }
   });
  }
  if(p.join('/')==='integrations/config'&&method==='GET')return json(200,{build:'042',googleMapsEnabled:Boolean(GOOGLE_MAPS_BROWSER_KEY),googleMapsBrowserKey:GOOGLE_MAPS_BROWSER_KEY,stripeEnabled:envEnabled('STRIPE_SECRET_KEY') || Boolean(STRIPE_PUBLISHABLE_KEY),stripePublishableKey:STRIPE_PUBLISHABLE_KEY,squareEnabled:envEnabled('SQUARE_ACCESS_TOKEN')&&envEnabled('SQUARE_LOCATION_ID')});
  if(p.join('/')==='integrations/health'&&method==='GET')return json(200,{googleMaps:GOOGLE_MAPS_BROWSER_KEY?'configured':'not-configured',twilio:envEnabled('TWILIO_ACCOUNT_SID')&&envEnabled('TWILIO_AUTH_TOKEN')&&envEnabled('TWILIO_PHONE_NUMBER')?'configured':'not-configured',emailProvider:'Postmark',postmark:Email.isConfigured()?'configured':'not-configured',teams:Teams.isConfigured()?'configured':'not-configured',teamsProvider:Teams.provider(),stripe:envEnabled('STRIPE_SECRET_KEY')||STRIPE_PUBLISHABLE_KEY?'configured':'not-configured',square:envEnabled('SQUARE_ACCESS_TOKEN')&&envEnabled('SQUARE_LOCATION_ID')?'configured':'not-configured',gps:'enabled',checkedAt:new Date().toISOString()});
  if(p[0]==='admin'&&p[1]==='social'&&p[2]==='preview'&&method==='GET'){
   await requireUser(bearer(event),['ADMIN']);
   const channels=parseChannels(event.queryStringParameters?.channels||process.env.SOCIAL_AUTOMATION_CHANNELS||'');
   const forcedPostId=clean(event.queryStringParameters?.postId||event.queryStringParameters?.forcedPostId||'');
   const preview=await previewSocialSelection({channels,forcedPostId});
   return json(200,{preview});
  }
  if(p[0]==='admin'&&p[1]==='social'&&p[2]==='publish'&&method==='POST'){
   await requireUser(bearer(event),['ADMIN']);
   const body=parseBody(event);
   const channels=parseChannels(body.channels||event.queryStringParameters?.channels||process.env.SOCIAL_AUTOMATION_CHANNELS||'');
   const dryRun=isDryRunValue(body.dryRun, isDryRunValue(process.env.SOCIAL_AUTOMATION_DRY_RUN,true));
   const forcedPostId=clean(body.postId||body.forcedPostId||'');
   const report=await runSocialPublish({channels,dryRun,forcedPostId});
   return json(200,{report});
  }
  if(p[0]==='admin'&&p[1]==='social'&&p[2]==='history'&&method==='GET'){
   await requireUser(bearer(event),['ADMIN']);
   const limit=Math.min(200,Math.max(1,Number(event.queryStringParameters?.limit||50)||50));
   const rows=await query(
    `SELECT run_date, channel, post_id, status, dry_run, payload, response, error_message, created_at
     FROM social_publish_history
     ORDER BY created_at DESC
     LIMIT $1`,
    [limit]
   ).catch(()=>({rows:[]}));
   return json(200,{history:rows.rows||[]});
  }
  if(p[0]==='settings'&&p[1]==='public'&&method==='GET'){
   const settings=await readPlatformSettings();
   return json(200,{pricing:settings.pricing,fareRules:settings.fareRules,pricingGov:settings.pricingGov,fareRulesGov:settings.fareRulesGov,activeServices:settings.activeServices,organization:settings.organization});
  }
  if(p[0]==='admin'&&p[1]==='document-grants'&&method==='POST'){
   const me=await requireUser(bearer(event),['ADMIN']);
   const body=parseBody(event);required(body,['email','documentKey','hours']);
   const document=await findSecureDocument(body.documentKey);
   if(!document)return json(400,{error:'Unknown document'});
   const hours=Math.min(720,Math.max(1,Number(body.hours)||0));
   const target=await query("SELECT id,email,scope_id FROM users WHERE lower(email)=lower($1) AND role='FACILITY' AND active=true LIMIT 1",[clean(body.email)]);
   if(!target.rows[0])return json(404,{error:'Active facility manager account not found'});
   const result=await query(`INSERT INTO secure_document_grants(user_id,facility_scope_id,document_key,granted_by,expires_at)
     VALUES($1,$2,$3,$4,now()+($5::text||' hours')::interval)
     RETURNING id,document_key,expires_at`,[target.rows[0].id,target.rows[0].scope_id||null,document.key,me.id,String(hours)]);
   const grant=result.rows[0];
   await audit('SECURE_DOCUMENT',String(grant.id),'ACCESS_GRANTED',{targetEmail:target.rows[0].email,documentKey:grant.document_key,expiresAt:grant.expires_at,by:me.email});
   return json(201,{grant:{id:grant.id,documentKey:grant.document_key,expiresAt:grant.expires_at}});
  }
  if(p[0]==='admin'&&p[1]==='document-grants'&&method==='GET'){
   await requireUser(bearer(event),['ADMIN']);
   const result=await query(`SELECT g.id,g.document_key,g.expires_at,g.revoked_at,g.created_at,u.email,u.display_name,u.scope_id
     FROM secure_document_grants g JOIN users u ON u.id=g.user_id ORDER BY g.created_at DESC LIMIT 250`);
   const titles=new Map((await listAllSecureDocuments()).map(document=>[document.key,document.title]));
   return json(200,{grants:result.rows.map(row=>({id:row.id,documentKey:row.document_key,documentTitle:titles.get(row.document_key)||row.document_key,email:row.email,name:row.display_name,facilityScopeId:row.scope_id,expiresAt:row.expires_at,revokedAt:row.revoked_at,createdAt:row.created_at,active:!row.revoked_at&&new Date(row.expires_at)>new Date()}))});
  }
  if(p[0]==='admin'&&p[1]==='document-grants'&&p[2]&&method==='PATCH'){
   const me=await requireUser(bearer(event),['ADMIN']);
   const result=await query('UPDATE secure_document_grants SET revoked_at=COALESCE(revoked_at,now()) WHERE id=$1 RETURNING id,document_key,revoked_at',[decodeURIComponent(p[2])]);
   if(!result.rows[0])return json(404,{error:'Document grant not found'});
   await audit('SECURE_DOCUMENT',String(result.rows[0].id),'ACCESS_REVOKED',{documentKey:result.rows[0].document_key,by:me.email});
   return json(200,{revoked:true,grant:result.rows[0]});
  }
  if(p[0]==='admin'&&p[1]==='secure-documents'&&method==='POST'){
   const me=await requireUser(bearer(event),['ADMIN']);
   const body=parseBody(event);required(body,['title','fileName','mimeType','dataBase64']);
   const mimeType=clean(body.mimeType).toLowerCase();
   if(!['image/png','image/jpeg'].includes(mimeType))return json(400,{error:'Upload a PNG or JPG document display image'});
   let fileData;try{fileData=Buffer.from(clean(body.dataBase64),'base64')}catch{return json(400,{error:'The uploaded document could not be decoded'})}
   if(!fileData.length||fileData.length>4*1024*1024)return json(400,{error:'Document image must be between 1 byte and 4 MB'});
   const validSignature=mimeType==='image/png'?fileData.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):fileData[0]===255&&fileData[1]===216&&fileData[2]===255;
   if(!validSignature)return json(400,{error:'File contents do not match the selected image type'});
   const key=`${secureDocumentSlug(body.title)}-${crypto.randomBytes(3).toString('hex')}`;
   const result=await query(`INSERT INTO secure_documents(document_key,title,description,original_name,mime_type,file_size,file_data,created_by)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING document_key,title,description,original_name,mime_type,file_size,created_at`,
     [key,clean(body.title).slice(0,160),clean(body.description).slice(0,500),clean(body.fileName).slice(0,255),mimeType,fileData.length,fileData,me.id]);
   const row=result.rows[0];await audit('SECURE_DOCUMENT',key,'DOCUMENT_UPLOADED',{title:row.title,fileName:row.original_name,fileSize:row.file_size,by:me.email});
   return json(201,{document:{key:row.document_key,title:row.title,description:row.description,originalName:row.original_name,mimeType:row.mime_type,fileSize:row.file_size,createdAt:row.created_at,uploaded:true}});
  }
  if(p[0]==='admin'&&p[1]==='secure-documents'&&method==='GET'){
   await requireUser(bearer(event),['ADMIN']);
   return json(200,{documents:(await listAllSecureDocuments()).map(({links,calculator,...document})=>document)});
  }
  if(p[0]==='secure-documents'&&method==='GET'&&p.length===1){
   const me=await requireUser(bearer(event),['FACILITY','ADMIN']);
   if(me.role==='ADMIN'){
    await audit('SECURE_DOCUMENT','catalog','ADMIN_PREVIEWED',{by:me.email});
    return json(200,{documents:(await listAllSecureDocuments()).map(document=>({...document,expiresAt:null,adminPreview:true}))});
   }
   const result=await query(`SELECT DISTINCT ON (document_key) document_key,expires_at FROM secure_document_grants
     WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>now() ORDER BY document_key,expires_at DESC`,[me.id]);
   await audit('SECURE_DOCUMENT','catalog','VIEWED',{by:me.email,count:result.rowCount});
   const documents=await Promise.all(result.rows.map(async row=>{const document=await findSecureDocument(row.document_key);return document?{...document,expiresAt:row.expires_at}:null}));
   return json(200,{documents:documents.filter(Boolean)});
  }
  if(p[0]==='secure-documents'&&p[1]&&p[2]==='image'&&method==='GET'){
   const me=await requireUser(bearer(event),['FACILITY','ADMIN']);
   const document=await findSecureDocument(decodeURIComponent(p[1]));
   if(!document)return json(404,{error:'Document not found'});
   const grant=me.role==='ADMIN'?{rows:[{id:'admin-preview'}]}:await query(`SELECT id FROM secure_document_grants WHERE user_id=$1 AND document_key=$2 AND revoked_at IS NULL AND expires_at>now() ORDER BY expires_at DESC LIMIT 1`,[me.id,document.key]);
   if(!grant.rows[0])return json(403,{error:'Document access is not active or has expired'});
   const stored=document.uploaded?await query('SELECT file_data,mime_type FROM secure_documents WHERE document_key=$1 AND active=true LIMIT 1',[document.key]):null;
   const image=document.uploaded?stored.rows[0]?.file_data:fs.readFileSync(path.join(__dirname,'_private-documents',document.asset));
   if(!image)return json(404,{error:'Document file not found'});
   const mimeType=document.uploaded?stored.rows[0].mime_type:'image/png';
   await audit('SECURE_DOCUMENT',String(grant.rows[0].id),me.role==='ADMIN'?'ADMIN_PAGE_PREVIEWED':'PAGE_VIEWED',{by:me.email,documentKey:document.key});
   return {statusCode:200,isBase64Encoded:true,headers:{'content-type':mimeType,'cache-control':'private, no-store, max-age=0','content-disposition':'inline','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; frame-ancestors 'self'"},body:image.toString('base64')};
  }
  if(p[0]==='admin'&&p[1]==='service-travel-analysis'&&method==='GET'){
   await requireUser(bearer(event),['ADMIN','DISPATCHER']);
   const settings=await readPlatformSettings();
   const analysis=await ServiceTravelAnalysis.readAnalysis(query,settings,{days:event.queryStringParameters?.days});
   return json(200,{analysis});
  }
  if(p[0]==='admin'&&p[1]==='settings'&&method==='GET'){
   await requireUser(bearer(event),['ADMIN','DISPATCHER']);
   const settings=await readPlatformSettings();
   return json(200,{settings});
  }
  if(p[0]==='admin'&&p[1]==='settings'&&method==='PATCH'){
   const me=await requireUser(bearer(event),['ADMIN']);
   const body=parseBody(event);
   const current=await readPlatformSettings();
   const next=writePlatformSettings({
    pricing:body.pricing||current.pricing,
    pricingGov:body.pricingGov||current.pricingGov,
    fareRulesGov:body.fareRulesGov||current.fareRulesGov,
    fareRules:{...current.fareRules,...(body.fareRules||{}),servicePolicies:Object.fromEntries(Object.entries(current.fareRules.servicePolicies).map(([service,policy])=>[service,{...policy,...(body.fareRules?.servicePolicies?.[service]||{})}]))},
    organization:body.organization||current.organization,
    activeServices:body.activeServices||current.activeServices
   },me.id);
   const saved=await next;
   await audit('SETTINGS','platform','UPDATED',{by:me.email,sections:Object.keys(body||{})});
   return json(200,{settings:saved});
  }
  if(p.join('/')==='flights/lookup'&&method==='POST'){
   const b=parseBody(event);
   if(!envEnabled('FLIGHTAWARE_API_KEY'))return json(503,{error:'Flight lookup is not configured yet.'});
   if(!await claimFlightLookup(event))return json(429,{error:'Too many flight lookups. Try again in a minute.'});
   const flight=await lookupFlight({flightNumber:b.flightNumber,date:b.date,airportStop:b.airportStop,apiKey:process.env.FLIGHTAWARE_API_KEY});
   if(!flight)return json(404,{error:'No matching flight was found for that number and date.'});
   return json(200,{flight});
  }
  if(p.join('/')==='locations/search'&&method==='GET'){
   const q=clean(event.queryStringParameters?.q);if(q.length<2)return json(200,{locations:[]});
   const r=await query(`SELECT facility_code AS id,name,address,'facility' AS type FROM facilities WHERE active=true AND (name ILIKE $1 OR address ILIKE $1) ORDER BY CASE WHEN name ILIKE $2 THEN 0 ELSE 1 END,name LIMIT 12`,[`%${q}%`,`${q}%`]);
   return json(200,{locations:r.rows});
  }
  if(p.join('/')==='booking/facilities'&&method==='GET'){
   const q=clean(event.queryStringParameters?.q).slice(0,120),id=clean(event.queryStringParameters?.id).slice(0,120);
   if(!id&&q.length<2)return json(200,{facilities:[]});
   const r=await query(id?'SELECT facility_code AS id,name,address FROM facilities WHERE active=true AND facility_code=$1':`SELECT facility_code AS id,name,address FROM facilities WHERE active=true AND (name ILIKE $1 OR address ILIKE $1) ORDER BY name LIMIT 25`,id?[id]:[`%${q}%`]);
   return json(200,{facilities:r.rows});
  }
  if(p[0]==='patient-feedback'&&method==='POST'&&p.length===1){
   const b=parseBody(event);
   if(clean(b.website))return json(202,{accepted:true});
   const rating=Number(b.rating),category=clean(b.category).toUpperCase(),suggestion=clean(b.suggestion);
   const allowedCategories=new Set(['DRIVER','TIMELINESS','COMMUNICATION','BOOKING','ACCESSIBILITY','LIVECARE','OTHER']);
   if(!Number.isInteger(rating)||rating<1||rating>5)return json(400,{error:'Choose a rating from 1 to 5 stars.'});
   if(!allowedCategories.has(category))return json(400,{error:'Choose what your feedback is about.'});
   if(suggestion.length<10||suggestion.length>2000)return json(400,{error:'Suggestion must be between 10 and 2,000 characters.'});
   const bookingReference=clean(b.bookingReference).toUpperCase().slice(0,40)||null;
   let feedbackUser=null;
   try{if(bearer(event))feedbackUser=await requireUser(bearer(event),['PATIENT'])}catch{}
   const feedbackReference=`FB-${new Date().toISOString().slice(0,10).replaceAll('-','')}-${crypto.randomInt(1000,9999)}`;
   await query(`INSERT INTO patient_feedback(feedback_reference,user_id,booking_reference,rating,category,suggestion,contact_permission) VALUES($1,$2,$3,$4,$5,$6,$7)`,[feedbackReference,feedbackUser?.id||null,bookingReference,rating,category,suggestion,Boolean(b.contactPermission)]);
   return json(201,{accepted:true,reference:feedbackReference});
  }
  if(p[0]==='booking-drafts'&&method==='POST'&&p.length===1){
   const b=parseBody(event);required(b,['draftToken','phone']);
   const digits=normalizeE164(b.phone);
   if(!digits)return json(400,{error:'Enter a valid international phone number with country code, such as +1 240 555 0101'});
   const step=['RIDER','ROUTE','RIDE','REVIEW','PAYMENT'].includes(clean(b.currentStep).toUpperCase())?clean(b.currentStep).toUpperCase():'RIDER';
   await query(`INSERT INTO booking_drafts(draft_token,name,phone,email,current_step,last_activity_at,reminder_due_at,updated_at) VALUES($1,$2,$3,$4,$5,now(),now()+interval '5 minutes',now()) ON CONFLICT(draft_token) DO UPDATE SET name=EXCLUDED.name,phone=EXCLUDED.phone,email=EXCLUDED.email,current_step=EXCLUDED.current_step,last_activity_at=now(),reminder_due_at=CASE WHEN booking_drafts.reminder_sent_at IS NULL THEN now()+interval '5 minutes' ELSE booking_drafts.reminder_due_at END,updated_at=now() WHERE booking_drafts.completed_at IS NULL`,[clean(b.draftToken).slice(0,100),clean(b.name)||null,digits,clean(b.email)||null,step]);
   return json(202,{saved:true,reminderInMinutes:5});
  }
  if(p[0]==='booking-drafts'&&p[1]&&p[2]==='complete'&&method==='POST'){
   await query('UPDATE booking_drafts SET completed_at=now(),updated_at=now() WHERE draft_token=$1',[decodeURIComponent(p[1])]);
   return json(200,{completed:true});
  }
  if(p.join('/')==='promotions/validate'&&method==='POST'){
   await ensureBookingPromotionsSchema();
   const b=parseBody(event),codeHash=promotionHash(b.code);
   const result=await query(`SELECT description,fixed_total,percent_off FROM booking_promotions WHERE code_hash=$1 AND active=true AND redeemed_booking_reference IS NULL AND (service IS NULL OR lower(service)=lower($2)) AND (trip_date IS NULL OR trip_date=$3::date) LIMIT 1`,[codeHash,clean(b.service),normalizeTripDate(b.date)]).catch(error=>error?.code==='42P01'?{rows:[]}:Promise.reject(error));
   const promotion=result.rows[0];
   if(!promotion)return json(400,{error:'This coupon is invalid, already used, or does not apply to the selected ride type and date.'});
   const currentFare=Math.max(0,Number(b.currentFare||0)),percentOff=Number(promotion.percent_off||0);
   const total=promotion.fixed_total!=null?Number(promotion.fixed_total):Number((currentFare*(1-percentOff/100)).toFixed(2));
   return json(200,{valid:true,total,savings:Math.max(0,currentFare-total),percentOff,description:promotion.description});
  }
  if(p[0]==='bookings'&&method==='POST'&&p.length===1){
   const b=parseBody(event);required(b,['name','phone','pickup','destination','date','time']);
   const submittedService=normalizeBariatricService(b.service).toLowerCase().replace(/[_-]+/g,' ');
   const serviceAliases={'additional capacity':'bariatric','facility transfer':'facility_transfer','ift':'facility_transfer','critical care':'facility_transfer_critical'};
   const normalizedService=serviceAliases[submittedService]||clean(b.service).toLowerCase();
   const restrictedServices=new Set(['ambulatory','wheelchair','broda','stretcher','bariatric']);
   const privilegedServiceRoles=new Set(['ADMIN','ADMINISTRATOR','DISPATCH','DISPATCHER','FACILITY','FACILITY_MANAGER','TESTER','TEST','TEST_ACCOUNT','QA']);
   let bookingActor=null;
   try{if(bearer(event))bookingActor=await requireUser(bearer(event))}catch{}
   const actorRole=String(bookingActor?.role||'CUSTOMER').trim().toUpperCase().replace(/[\s-]+/g,'_');
   const roleAliases={ADMINISTRATOR:'ADMIN',DISPATCH:'DISPATCHER',FACILITY_MANAGER:'FACILITY',TEST:'TESTER',TEST_ACCOUNT:'TESTER',QA:'TESTER'};
   const normalizedRole=roleAliases[actorRole]||actorRole;
   if(!normalizedService)return json(400,{error:'Service type is required. Select a service to continue.'});
   if(!['ambulatory','wheelchair','broda','stretcher','bariatric','bls','als1','als2','facility_transfer','facility_transfer_critical'].includes(normalizedService))return json(400,{error:'Select a valid service type.'});
   if(!privilegedServiceRoles.has(actorRole)&&!privilegedServiceRoles.has(normalizedRole)&&!restrictedServices.has(normalizedService))return json(403,{error:'This account cannot book that service type.'});
   b.service=normalizedService;
   const phoneDigits=normalizeE164(b.phone);
   if(!phoneDigits)return json(400,{error:'Enter a valid international phone number with country code, such as +1 240 555 0101'});
   const contacts=bookingContacts(b);b.email=contacts.email;
   if(clean(b.payerType).toUpperCase()==='INSURANCE'&&!clean(b.insuranceCarrier))return json(400,{error:'Private insurance provider is required'});
  // Detect booking source and billing behavior by role.
  // The actor was resolved above so service access is checked before booking work begins.
  const isMockTrip=clean(b.tripMode).toUpperCase()==='MOCK';
  if(isMockTrip&&!['ADMIN','DISPATCHER'].includes(actorRole))return json(403,{error:'Only Admin or Dispatch can create mock trips.'});
  const caretakerSubject=await require('./_shared/caretaker-access.cjs').bookingSubject(bookingActor,b);
  const scheduleBasis=clean(b.scheduleBasis).toUpperCase()==='PICKUP'?'PICKUP':'APPOINTMENT';
  const appointmentTime=normalizeOptionalTripTime(b.appointmentTime||'');
  if(scheduleBasis==='APPOINTMENT'&&!appointmentTime)return json(400,{error:'Appointment time is required and must be valid (for example 2:00 PM).'});
  const destinations=(Array.isArray(b.destinations)?b.destinations:[b.destination]).map((value)=>clean(value)).filter(Boolean);
  const flightInfo=normalizeBookingFlightInfo(b.flightInfo,b.date);
  const submittedAppointments=Array.isArray(b.appointmentTimes)?b.appointmentTimes:[];
  const appointmentTimes=(submittedAppointments.length?submittedAppointments:[{leg:1,destination:destinations[0]||clean(b.destination),appointmentTime}]).map((item,index)=>({leg:index+1,destination:clean(item?.destination||destinations[index]||''),appointmentTime:normalizeOptionalTripTime(item?.appointmentTime||'')}));
  if(destinations.length>1&&(appointmentTimes.length!==destinations.length||appointmentTimes.some((item)=>!item.appointmentTime)))return json(400,{error:'An appointment time is required for every destination stop.'});
  const stopWaitMinutes=(Array.isArray(b.stopWaitMinutes)?b.stopWaitMinutes:[]).map((value)=>Math.max(0,Number(value)||0));
  const additionalWaitMinutes=Math.max(0,Number(b.waitMinutes)||0);
  const scheduleFeasibility=b.scheduleFeasibility&&typeof b.scheduleFeasibility==='object'?b.scheduleFeasibility:null;
  if(destinations.length>1&&scheduleFeasibility?.feasible===false&&!scheduleFeasibility?.pending)return json(400,{error:clean(scheduleFeasibility.message)||'The multi-stop schedule is not feasible for one driver.'});
  const tripType=['ONE_WAY','ROUND_TRIP','RECURRING'].includes(clean(b.tripType).toUpperCase())?clean(b.tripType).toUpperCase():'ONE_WAY';
  const returnTripDate=tripType==='ROUND_TRIP'?normalizeTripDate(b.returnTripDate||''):null;
  const returnTripTime=tripType==='ROUND_TRIP'?normalizeOptionalTripTime(b.returnTripTime||''):null;
  const recurrenceDays=tripType==='RECURRING'?[...new Set((Array.isArray(b.recurrenceDays)?b.recurrenceDays:[]).map((day)=>clean(day).toUpperCase()).filter((day)=>['MON','TUE','WED','THU','FRI','SAT','SUN'].includes(day)))]:[];
  const recurrenceEndDate=tripType==='RECURRING'?normalizeTripDate(b.recurrenceEndDate||''):null;
  if(tripType==='ROUND_TRIP'&&(!returnTripDate||!returnTripTime))return json(400,{error:'Return date and pickup time are required for a round trip'});
  if(tripType==='RECURRING'&&(!recurrenceEndDate||!recurrenceDays.length))return json(400,{error:'Recurring rides require at least one weekday and an end date'});
  if(tripType==='RECURRING'){const start=new Date(`${normalizeTripDate(b.date)}T00:00:00Z`);const end=new Date(`${recurrenceEndDate}T00:00:00Z`);if(end<start||end-start>84*86400000)return json(400,{error:'Recurring ride schedules must end within 12 weeks of the first ride'});}
  const pickupTimeEstimate=clean(b.pickupTimeEstimate||b.time||'');
  const yardAddress=clean(b.yardAddress||'');
  const yardToPickupMinutes=Number(b.yardToPickupMinutes);
  const yardToPickupTrafficMinutes=Number(b.yardToPickupTrafficMinutes);
  const checkInTime=normalizeOptionalTripTime(b.checkInTime||b.driverReportTime||'');
  const preTripInspectionMinutes=Number(b.preTripInspectionMinutes);
  const requestedByRole=clean(b.requestedByRole||actorRole||'CUSTOMER').toUpperCase();

  let bookingSource='CUSTOMER';
  if(actorRole==='FACILITY') bookingSource='FACILITY';
  else if(actorRole==='DISPATCHER') bookingSource='DISPATCH';
  else if(actorRole==='DRIVER') bookingSource='DRIVER_REFERRAL';
  else if(actorRole==='PATIENT'||actorRole==='RIDER') bookingSource='PATIENT';
  else if(actorRole==='ADMIN'||actorRole==='BILLING') bookingSource='STAFF';
  bookingSource=normalizeBookingSource(bookingSource);
  if(isMockTrip)bookingSource='MOCK';
  const bookingFacility=await resolveBookingFacility(query,bookingActor,b.facilityId);
  // Patient institution named by a public booker (booking app / Nex):
  // the patient is at a hospital, nursing home, rehab or other
  // healthcare institution, so the booking prices on the competitive
  // (institutional) rate set and the name is kept on the trip record.
  const institutionName=clean(b.institutionName).slice(0,200);
  const paymentPolicy=isMockTrip?{payerType:'SELF_PAY',requiresDeposit:false,requiresApproval:false,coverageStatus:'MOCK',coverageMessage:'MOCK TRIP — pricing test only'}:bookingPaymentPolicy({authenticated:Boolean(bookingActor),bookingSource,payerType:b.payerType,service:b.service,facilityAssociated:Boolean(bookingFacility)});
  const initialStatus=isMockTrip?'MOCK':paymentPolicy.requiresDeposit?'PENDING_PAYMENT':paymentPolicy.requiresApproval?'PENDING_APPROVAL':'SUBMITTED';

  const baseNotes=(isMockTrip?'MOCK TRIP — pricing test only. No live transport, reminders, or payments.\n':'')+(clean(b.notes)||'');
  const metadataNotes=[
   appointmentTimes.length>1?`Stop appointments: ${appointmentTimes.map((item)=>`Stop ${item.leg} (${item.destination}): ${item.appointmentTime}`).join('; ')}`:'',
   stopWaitMinutes.length?`Expected stop times: ${stopWaitMinutes.map((minutes,index)=>`Stop ${index+1}: ${Math.round(minutes)} min`).join('; ')}`:'',
   additionalWaitMinutes?`Additional driver waiting: ${additionalWaitMinutes} min`:'',
   b.fareInputs&&typeof b.fareInputs==='object'?`Fare inputs: ${JSON.stringify(b.fareInputs)}`:'',
   Number(b.deadheadCharge)>0?`Deadhead mileage charge: $${Number(b.deadheadCharge).toFixed(2)}; empty segments: ${(Array.isArray(b.deadheadSegments)?b.deadheadSegments:[]).map(value=>`${Number(value).toFixed(2)} mi`).join('; ')}`:'',
   Number(b.shortNoticeCharge)>0?`Pickup within 24 hours: $${Number(b.shortNoticeCharge).toFixed(2)} (30% of qualifying base fares)`:'',
   Number(b.waitingCharge)>0?`Estimated waiting charge before discounts and card processing: $${Number(b.waitingCharge).toFixed(2)}`:'',
   appointmentTimes.length>1&&scheduleFeasibility?.message?`One-driver schedule check: ${clean(scheduleFeasibility.message)}`:'',
   pickupTimeEstimate?`Pickup estimate: ${pickupTimeEstimate}`:'',
    yardAddress?`Yard start: ${yardAddress}`:'',
    Number.isFinite(yardToPickupMinutes)&&yardToPickupMinutes>0?`Yard to pickup estimate: ${Math.round(yardToPickupMinutes)} min`:'',
    Number.isFinite(yardToPickupTrafficMinutes)&&yardToPickupTrafficMinutes>0?`Yard to pickup traffic estimate: ${Math.round(yardToPickupTrafficMinutes)} min`:'',
    checkInTime?`Check-in time: ${checkInTime}`:'',
    Number.isFinite(preTripInspectionMinutes)&&preTripInspectionMinutes>=0?`Pre-trip inspection buffer: ${Math.round(preTripInspectionMinutes)} min`:'',
   requestedByRole?`Requested by role: ${requestedByRole}`:'',
   `Schedule basis: ${scheduleBasis}`,
  flightInfo?`Airport flight: ${flightInfo.flightNumber||'unspecified'} ${flightInfo.movement.toLowerCase()} at ${flightInfo.airport.name||flightInfo.airport.code||flightInfo.airportName||'selected airport'}${flightInfo.terminal?`, terminal ${flightInfo.terminal}`:''}${flightInfo.gate?`, gate ${flightInfo.gate}`:''} (${flightInfo.terminalSource})`:'',
   paymentPolicy.payerType==='INSURANCE'&&clean(b.insuranceCarrier)?`Insurance carrier: ${clean(b.insuranceCarrier)}`:'',
   institutionName?`Patient institution: ${institutionName} (competitive institutional rate applied)`:'',
   tripType==='ROUND_TRIP'?`Round trip return: ${returnTripDate} ${returnTripTime}`:'',
   tripType==='RECURRING'?`Recurring schedule: ${recurrenceDays.join(', ')} through ${recurrenceEndDate}`:'',
   clean(b.paymentWindowLabel)?clean(b.paymentWindowLabel):''
  ].filter(Boolean).join(' | ');
  const notesWithAppointment=scheduleBasis==='APPOINTMENT'?upsertAppointmentNote([baseNotes,metadataNotes].filter(Boolean).join(baseNotes&&metadataNotes?'\n':''),appointmentTime):[baseNotes,metadataNotes,appointmentTime?`Estimated arrival time: ${appointmentNoteLabel(appointmentTime)}`:''].filter(Boolean).join(baseNotes?'\n':'');
  const composedNotes=upsertCheckInNote(notesWithAppointment,checkInTime);

   const ref=(isMockTrip?'MOCK-':'')+reference();
   if(!b.fareInputs)return json(400,{error:'Current fare inputs are required. Refresh the booking estimate before submitting.'});
   const bookingRateSet=NexusFare.resolveRateSet({rateSet:b.rateSet,bookingSource,facilityId:bookingFacility?.facility_code||b.facilityId,payerType:paymentPolicy.payerType,brokerCompanyName:b.brokerCompanyName,submitterEntity:b.submitterEntity,institutionName});
   let submittedFare;
   {
    const fareSettings=await readPlatformSettings();
    const [fareBooking]=await TripTiming.hydrate([{...b,vehicleUnit:null,date:b.date,time:pickupTimeEstimate||b.time,pickupTime:pickupTimeEstimate||b.time,appointmentDate:b.appointmentDate||b.date,appointmentTime,tripType,returnTripDate,returnTripTime,bookingSource,rateSet:bookingRateSet,facilityId:bookingFacility?.facility_code||b.facilityId||null,payerType:paymentPolicy.payerType}],fareSettings,query);
    if(b.fareInputs.routeVerified)NexusRoute.validate(b.fareInputs,fareBooking,fareSettings.organization?.yardAddress);
    submittedFare=NexusFare.calculateBooking(fareBooking,b.fareInputs,fareSettings).discountedTotal;
   }
   const codeHash=clean(b.promotionCode)?promotionHash(b.promotionCode):'';
   if(codeHash)await ensureBookingPromotionsSchema();
  await ensureBookingFlightSchema();
  await ensureBookingRateSetSchema();
   let fare=submittedFare,promotionLabel=null,promotionDiscount=0,r;
  const insertSql=`INSERT INTO bookings(reference,name,phone,email,service,pickup,destination,trip_date,trip_time,status,notes,pickup_lat,pickup_lng,destination_lat,destination_lng,distance_miles,estimated_duration,estimated_fare,booking_source,submitter_entity,broker_company_name,broker_accepted_rate,facility_id,payer_type,requires_deposit,deposit_amount,balance_due,coverage_status,coverage_message,trip_type,return_trip_date,return_trip_time,recurrence_days,recurrence_end_date,promotion_code,fare_before_promotion,promotion_discount,caretaker_owner_id,caretaker_patient_id,caretaker_subject_id,created_at,updated_at,flight_info,alternate_phone,alternate_email,rate_set)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33::jsonb,$34,$35,$36,$37,$38,$39,$40,now(),now(),$41::jsonb,$42,$43,$44) RETURNING *`;
  const insertParams=()=>[ref,clean(b.name),clean(b.phone),clean(b.email)||null,clean(b.service),clean(b.pickup),clean(b.destination),b.date,pickupTimeEstimate||b.time,initialStatus,composedNotes||null,b.pickupLat||null,b.pickupLng||null,b.destinationLat||null,b.destinationLng||null,b.distanceMiles||null,clean(b.estimatedDuration)||null,fare,bookingSource,clean(b.requestedByUser||bookingActor?.email||'')||null,bookingSource==='BROKER'?clean(b.brokerCompanyName||'')||null:null,bookingSource==='BROKER'&&b.brokerAcceptedRate!=null?Number(b.brokerAcceptedRate):null,bookingFacility?.facility_code||null,paymentPolicy.payerType,paymentPolicy.requiresDeposit,paymentPolicy.requiresDeposit?fare*.25:0,paymentPolicy.requiresDeposit?fare*.75:fare,paymentPolicy.coverageStatus,paymentPolicy.coverageMessage||null,tripType,returnTripDate,returnTripTime,JSON.stringify(recurrenceDays),recurrenceEndDate,promotionLabel,codeHash?submittedFare:null,promotionDiscount,caretakerSubject?.ownerId||null,caretakerSubject?.profileId||null,caretakerSubject?.subjectId||null,flightInfo?JSON.stringify(flightInfo):null,contacts.alternatePhone,contacts.alternateEmail,(b.rateSet==='gov'||b.rateSet==='standard')?b.rateSet:(bookingRateSet==='gov'&&institutionName?'gov':null)];
   if(codeHash){
    const client=await getPool().connect();
    try{
     await client.query('BEGIN');
     const claimed=await client.query(`UPDATE booking_promotions SET redeemed_booking_reference=$2,redeemed_at=now() WHERE code_hash=$1 AND active=true AND redeemed_booking_reference IS NULL AND (service IS NULL OR lower(service)=lower($3)) AND (trip_date IS NULL OR trip_date=$4::date) RETURNING display_code,fixed_total,percent_off`,[codeHash,ref,clean(b.service),normalizeTripDate(b.date)]);
     if(!claimed.rows[0])throw Object.assign(new Error('This coupon is invalid, already used, or does not apply to this ride.'),{statusCode:409});
     promotionLabel=claimed.rows[0].display_code;fare=claimed.rows[0].fixed_total!=null?Number(claimed.rows[0].fixed_total):Number((submittedFare*(1-Number(claimed.rows[0].percent_off||0)/100)).toFixed(2));promotionDiscount=Math.max(0,submittedFare-fare);
     r=await client.query(insertSql,insertParams());
     await client.query('COMMIT');
    }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
  }else r=await query(insertSql,insertParams());
   if(b.appointmentDate)await query('UPDATE bookings SET appointment_date=$2::date WHERE reference=$1',[ref,normalizeTripDate(b.appointmentDate)]);
   const timingBooking={...mapBooking(r.rows[0]),appointmentDate:normalizeTripDate(b.appointmentDate||b.date),appointmentTime,fareInputs:b.fareInputs};
   const timingPlan=await TripTiming.persist(timingBooking,await readPlatformSettings(),query);
   r.rows[0].timing_plan=timingPlan;r.rows[0].appointment_date=timingBooking.appointmentDate;
   await query('INSERT INTO trip_status_history(booking_reference,status,status_label,note,actor) VALUES($1,$2,$3,$4,$5)',[ref,initialStatus,statusLabel(initialStatus),paymentPolicy.coverageMessage||(paymentPolicy.requiresDeposit?'Awaiting required 25% deposit':paymentPolicy.requiresApproval?'Awaiting payer eligibility approval':'Online transportation request received'),bookingActor?.display_name||bookingSource||'PUBLIC']);
   if(isMockTrip){
    await query("UPDATE bookings SET reminder_sent=true,payment_status='MOCK',balance_due=0 WHERE reference=$1",[ref]);
    await audit('BOOKING',ref,'MOCK_CREATED',{actor:bookingActor.email,bookingSource:'MOCK'});
    return json(201,{booking:{...mapBooking(r.rows[0]),bookingSource:'MOCK',status:'MOCK',paymentStatus:'MOCK',balanceDue:0},persisted:true,isMockTrip:true,requiresOnlinePayment:false,clientMessage:`MOCK TRIP ${ref} created. No transport or payment requested.`});
   }
   await query("UPDATE booking_drafts SET completed_at=now(),updated_at=now() WHERE completed_at IS NULL AND regexp_replace(phone,'\\D','','g')=$1",[phoneDigits.replace(/\D/g,'')]).catch(()=>{});
  await audit('BOOKING',ref,'CREATED',{source:'UNIFIED_BOOKING',service:b.service,bookingSource,requestedByRole,appointmentTime:appointmentTime||null,appointmentTimes,pickupTimeEstimate:pickupTimeEstimate||null,referralIncentiveEligible:bookingSource==='DRIVER_REFERRAL'});
  const mappedBooking=mapBooking(r.rows[0]);
  const booking={...mappedBooking,appointmentTime,appointmentTimes,pickupTime:pickupTimeEstimate||mappedBooking.time,requestedByRole,requestedByUser:clean(b.requestedByUser||bookingActor?.email||'')};
  const calendarSync=await syncCalendarLifecycle(booking);
   // Complete assignment and its notifications before the function returns.
   // The booking confirmation that follows immediately includes the driver,
   // so the patient does not also need the separate driver-assigned message.
   if(!paymentPolicy.requiresDeposit&&!paymentPolicy.requiresApproval)await autoAssign(r.rows[0],{patientDriverAssigned:false});
   let notifications;
   const isFacilityInvoice=paymentPolicy.facilityBilling===true;
   const isDriverReferral=bookingSource==='DRIVER_REFERRAL';

   if(isFacilityInvoice){
    const facilityTeams=await sendBookingTeamsAlert(booking,'New Facility Trip Booked','New Trip Booked');
    const direct=await notifyBookingPending(booking,{subject:`Facility booking received — ${ref}`,statusText:'was received',detail:'The trip is on the facility account. A detailed invoice will be sent after completion.'});
    const facilityNotifications={...direct,teams:facilityTeams};
    await query('UPDATE bookings SET notification_status=$2::jsonb WHERE reference=$1',[ref,JSON.stringify(facilityNotifications)]).catch(()=>{});
    return json(201,{booking:{...booking,notifications:facilityNotifications},invoiceSent:false,invoiceAfterCompletion:true,requiresOnlinePayment:false,calendarSync,clientMessage:'Booking created. A detailed invoice will be sent to facility managers after the trip is complete.'});
    /* Legacy pre-trip invoicing retained below only for deployment rollback reference.
    const invoiceTargetEmail=bookingSource==='FACILITY'
      ? clean(bookingActor?.email||booking.email)
      : clean(booking.email||bookingActor?.email);
    notifications=await sendInvoice({...booking,email:invoiceTargetEmail||booking.email});
      const teamsNotification=await sendBookingTeamsAlert(booking,'🚐 New Trip Booked — Admin_NMT','New Trip Booked');
      const mergedNotifications={...notifications,teams:teamsNotification};
      await query('UPDATE bookings SET payment_status=$2,notification_status=$3::jsonb WHERE reference=$1',[ref,'INVOICED',JSON.stringify(mergedNotifications)]).catch(()=>{});
      return json(201,{booking:{...booking,paymentStatus:'INVOICED',notifications:mergedNotifications},invoiceSent:true,requiresOnlinePayment:false,clientMessage:'Booking created. Invoice sent by email.'});
    */
   }

  if(paymentPolicy.requiresDeposit){
   const teamsNotification=await sendBookingTeamsAlert(booking,'New Trip Awaiting Deposit','Deposit Required');
   const detail=paymentPolicy.coverageNotAvailable?`${paymentPolicy.coverageMessage} A 25% self-pay deposit is required to confirm.`:'A 25% deposit or full payment is required to confirm this booking.';
   const direct=await notifyBookingPending(booking,{subject:`Deposit required — ${ref}`,statusText:'is awaiting payment',detail});
  return json(201,{booking,requiresOnlinePayment:true,depositRequired:true,coverageNotAvailable:paymentPolicy.coverageNotAvailable,coverageStatus:paymentPolicy.coverageStatus,calendarSync,clientMessage:paymentPolicy.coverageNotAvailable?`${paymentPolicy.coverageMessage} Pay the 25% self-pay deposit to confirm booking ${ref}.`:`Ride request created. Pay the 25% deposit to confirm booking ${ref}.`,notifications:{...direct,teams:teamsNotification}});
  }

  if(paymentPolicy.requiresApproval){
   const teamsNotification=await sendBookingTeamsAlert(booking,'New Trip Pending Payer Approval','Approval Required');
   const direct=await notifyBookingPending(booking,{subject:`Booking pending approval — ${ref}`,statusText:'is pending approval',detail:paymentPolicy.coverageMessage});
  return json(202,{booking,requiresOnlinePayment:false,pendingApproval:true,coverageStatus:paymentPolicy.coverageStatus,calendarSync,clientMessage:`Booking ${ref} is pending approval. ${paymentPolicy.coverageMessage}`,notifications:{...direct,teams:teamsNotification}});
  }

  notifications=await notifyBooking(booking);
   const extra={};
   if(isDriverReferral){
    extra.driverReferral=await sendDriverReferralIncentiveAlert(booking,bookingActor?.email).catch((err)=>({email:{status:'failed',error:err.message}}));
    await audit('BOOKING',ref,'DRIVER_REFERRAL_INCENTIVE',{amount:10,currency:'USD',driverEmail:clean(bookingActor?.email||''),status:extra.driverReferral?.email?.status||'queued'});
   }
  const mergedNotifications={...notifications,...extra,calendar:calendarSync};
   await query('UPDATE bookings SET notification_status=$2::jsonb WHERE reference=$1',[ref,JSON.stringify(mergedNotifications)]).catch(()=>{});
   const paymentNotice='A secure payment link will be sent to the passenger 60 to 30 minutes before pickup.';
  return json(201,{booking:{...booking,notifications:mergedNotifications},requiresOnlinePayment:false,clientMessage:`Booking created. ${paymentNotice}`});
  }
  if(p[0]==='bookings'&&p[1]&&method==='GET'){
   const phone=clean(event.queryStringParameters?.phone);if(!phone)return json(400,{error:'Phone number is required'});
   const searchRef=decodeURIComponent(p[1]);
   // Try matching by reference first, then by name
   let r=await query('SELECT * FROM bookings WHERE reference=$1 AND regexp_replace(phone,\'\\D\',\'\',\'g\')=regexp_replace($2,\'\\D\',\'\',\'g\')',[searchRef,phone]);
   if(!r.rows[0]){r=await query('SELECT * FROM bookings WHERE LOWER(name)=LOWER($1) AND regexp_replace(phone,\'\\D\',\'\',\'g\')=regexp_replace($2,\'\\D\',\'\',\'g\') ORDER BY created_at DESC LIMIT 1',[searchRef,phone]);}
   if(!r.rows[0])return json(404,{error:'Request not found'});return json(200,{booking:await mapPatientBooking(r.rows[0])});
  }
  // Cancel booking
  if(p[0]==='bookings'&&p[1]&&p[2]==='accept'&&method==='POST'){
   const token=bearer(event);
   let u;
   try{
    u=await requireUser(token,['DRIVER','ADMIN','DISPATCHER']);
   }catch(err){
    const fallbackSession=getFallbackSession(token);
    if(fallbackSession?.user?.role==='DRIVER'){
     const ref=decodeURIComponent(p[1]);
    const accepted=acceptFallbackAssignment(fallbackSession.user,ref);
     if(!accepted)return json(404,{error:'Booking not found'});
     return json(200,{booking:mapBooking(accepted),message:'Trip accepted'});
    }
    throw err;
   }
   const ref=decodeURIComponent(p[1]);
   const booking=await query('SELECT * FROM bookings WHERE reference=$1',[ref]);
   if(!booking.rows[0])return json(404,{error:'Booking not found'});
   if(MockAssignments.isMock(booking.rows[0]))return json(409,{error:'Mock assignments are for review only.'});
   if(!isDriverAssignableStatus(booking.rows[0].status))return json(409,{error:'This booking is not currently available for acceptance'});
  const nextStatus=normalizeDriverAcceptanceStatus(booking.rows[0].status);
   const updated=await query(`UPDATE bookings SET status=$2, driver_name=COALESCE($3,driver_name), driver_scope_id=COALESCE($4,driver_scope_id), updated_at=now() WHERE reference=$1 RETURNING *`,[ref,nextStatus,clean(u.display_name||u.email||'Driver')||null,clean(u.scope_id||u.scopeId||null)||null]);
   if(!updated.rows[0])return json(404,{error:'Booking not found'});
   await query('INSERT INTO trip_status_history(booking_reference,status,status_label,note,actor) VALUES($1,$2,$3,$4,$5)',[ref,nextStatus,statusLabel(nextStatus),`Accepted by ${u.display_name||u.email||'driver'}`,'DRIVER']);
   const notifications=await sendTripStakeholderUpdate(booking.rows[0],updated.rows[0],u,'Driver accepted the trip').catch(()=>({status:'failed'}));
   return json(200,{booking:mapBooking(updated.rows[0]),notifications,message:'Trip accepted'});
  }
  if(p[0]==='bookings'&&p[1]&&p[2]==='cancel'&&method==='POST'){
   const b=parseBody(event);const phone=clean(b.phone);if(!phone)return json(400,{error:'Phone number is required to cancel'});
   const ref=decodeURIComponent(p[1]);
   const r=await query('SELECT * FROM bookings WHERE reference=$1 AND regexp_replace(phone,\'\\D\',\'\',\'g\')=regexp_replace($2,\'\\D\',\'\',\'g\')',[ref,phone]);
   if(!r.rows[0])return json(404,{error:'Booking not found or phone number does not match'});
   if(['CANCELLED','COMPLETED','IN_TRANSIT','ARRIVED'].includes(r.rows[0].status))return json(400,{error:`Cannot cancel a booking with status: ${r.rows[0].status}`});
    const settings=await readPlatformSettings();
    const fareRules=settings.fareRules||{};
    const tripAt=new Date(`${String(r.rows[0].trip_date||'')}T${String(r.rows[0].trip_time||'00:00:00')}`);
    const createdAt=new Date(r.rows[0].created_at||Date.now());
    const now=new Date();
    const hoursUntilTrip=(tripAt.getTime()-now.getTime())/36e5;
    const bookingLeadHours=(tripAt.getTime()-createdAt.getTime())/36e5;
    const windowHours=Math.max(0,Number(fareRules.cancellationWindowHours||24));
    const leadHours=Math.max(0,Number(fareRules.cancellationLeadHours||72));
    const applyWindow=Number.isFinite(hoursUntilTrip)&&hoursUntilTrip<=windowHours;
    const applyLead=Number.isFinite(bookingLeadHours)&&bookingLeadHours>=leadHours;
    const policyKey=resolveServicePolicyKey(r.rows[0].service);
    const servicePolicy=fareRules.servicePolicies?.[policyKey]||{};
    const serviceCancellationFee=Math.max(0,Number(servicePolicy.cancellationFee ?? fareRules.cancellationFee ?? 0));
    const cancellationFeeApplied=Boolean(applyWindow&&applyLead&&serviceCancellationFee>0);
    const cancellationFeeAmount=cancellationFeeApplied?serviceCancellationFee:0;
    const ruleSnapshot={policyKey,cancellationWindowHours:windowHours,cancellationLeadHours:leadHours,hoursUntilTrip:Number.isFinite(hoursUntilTrip)?Number(hoursUntilTrip.toFixed(2)):null,bookingLeadHours:Number.isFinite(bookingLeadHours)?Number(bookingLeadHours.toFixed(2)):null,applied:cancellationFeeApplied};
    const updated=await query('UPDATE bookings SET status=$2,cancelled_at=now(),cancel_reason=$3,cancellation_fee_amount=$4,cancellation_fee_applied=$5,cancellation_rule_snapshot=$6::jsonb,payment_status=CASE WHEN $5 THEN $7 ELSE payment_status END,updated_at=now() WHERE reference=$1 RETURNING *',[ref,'CANCELLED',clean(b.reason)||'Cancelled by passenger',cancellationFeeAmount,cancellationFeeApplied,JSON.stringify(ruleSnapshot),cancellationFeeApplied?'DUE':'UNPAID']);
   await query('INSERT INTO trip_status_history(booking_reference,status,status_label,note,actor) VALUES($1,$2,$3,$4,$5)',[ref,'CANCELLED','cancelled',clean(b.reason)||'Cancelled by passenger','PASSENGER']);
    await audit('BOOKING',ref,'CANCELLED',{reason:clean(b.reason)||'Passenger request',cancellationFeeAmount,cancellationFeeApplied,policyKey});
   const booking=mapBooking(updated.rows[0]);
     const driverAlert=sendTripStakeholderUpdate(r.rows[0],updated.rows[0],{display_name:'Passenger'},clean(b.reason)||'Cancelled by passenger',{patientCopy:false}).catch(e=>console.error('[CANCEL_NOTIFY]',e.message));
   // Patient copy: branded cancellation (approved draft §4.6) to the primary
   // contact plus the alternate contact on the booking.
   const cancelView=PatientNotify.view(booking);
   const cancelContent=PatientNotify.cancellationContent(cancelView);
   const cancelAlternate=PatientNotify.cancellationContent(cancelView,{forAlternate:true});
   const patientCancel=sendPatientNotification(booking,{...cancelContent,alternateHtml:cancelAlternate.html});
   // Internal copy: company inbox / default team recipients keep the details.
   const internalCancel=sendEmail(buildEmailRecipients(process.env.COMPANY_EMAIL||null),`Trip cancellation: ${ref}`,`<h2>Trip Cancelled</h2><p><strong>Reference:</strong> ${ref}</p><p><strong>Passenger:</strong> ${booking.name} (${booking.phone})</p><p><strong>Route:</strong> ${booking.pickup} → ${booking.destination}</p><p><strong>Original Date/Time:</strong> ${booking.date} at ${booking.time}</p><p><strong>Reason:</strong> ${clean(b.reason)||'Passenger request'}</p>`);
   await Promise.allSettled([patientCancel,internalCancel,driverAlert]);
  const calendarSync=await syncCalendarLifecycle(updated.rows[0]);
  return json(200,{booking,calendarSync,cancellationFee:{applied:cancellationFeeApplied,amount:cancellationFeeAmount,policyKey,windowHours,leadHours},message:'Booking cancelled successfully'});
  }
  // Reschedule booking
  if(p[0]==='bookings'&&p[1]&&p[2]==='reschedule'&&method==='POST'){
   const b=parseBody(event);const phone=clean(b.phone);if(!phone)return json(400,{error:'Phone number is required to reschedule'});
   if(!b.date||!b.time)return json(400,{error:'New date and time are required'});
   const ref=decodeURIComponent(p[1]);
   const r=await query('SELECT * FROM bookings WHERE reference=$1 AND regexp_replace(phone,\'\\D\',\'\',\'g\')=regexp_replace($2,\'\\D\',\'\',\'g\')',[ref,phone]);
   if(!r.rows[0])return json(404,{error:'Booking not found or phone number does not match'});
   if(['CANCELLED','COMPLETED','IN_TRANSIT','ARRIVED'].includes(r.rows[0].status))return json(400,{error:`Cannot reschedule a booking with status: ${r.rows[0].status}`});
   const updated=await query('UPDATE bookings SET trip_date=$2,trip_time=$3,reminder_sent=false,updated_at=now() WHERE reference=$1 RETURNING *',[ref,b.date,b.time]);
  const calendarSync=await syncCalendarLifecycle(updated.rows[0]);
   await query('INSERT INTO trip_status_history(booking_reference,status,status_label,note,actor) VALUES($1,$2,$3,$4,$5)',[ref,r.rows[0].status,statusLabel(r.rows[0].status),`Rescheduled to ${b.date} at ${b.time}`,'PASSENGER']);
   await audit('BOOKING',ref,'RESCHEDULED',{newDate:b.date,newTime:b.time});
   const booking=mapBooking(updated.rows[0]);
   const driverAlert=sendTripStakeholderUpdate(r.rows[0],updated.rows[0],{display_name:'Passenger'},`Rescheduled to ${b.date} at ${b.time}`,{patientCopy:false}).catch(e=>console.error('[RESCHEDULE_NOTIFY]',e.message));
   // Patient copy: branded update (approved draft §4.4 pattern via §4.6 note)
   // to the primary contact plus the alternate contact on the booking.
   const rescheduleView=PatientNotify.view(booking);
   const rescheduleContent=PatientNotify.rescheduleContent(rescheduleView);
   const rescheduleAlternate=PatientNotify.rescheduleContent(rescheduleView,{forAlternate:true});
   const patientReschedule=sendPatientNotification(booking,{...rescheduleContent,alternateHtml:rescheduleAlternate.html});
   // Internal copy: company inbox / default team recipients keep the details.
   const internalReschedule=sendEmail(buildEmailRecipients(process.env.COMPANY_EMAIL||null),`Trip rescheduled: ${ref}`,`<h2>Trip Rescheduled</h2><p><strong>Reference:</strong> ${ref}</p><p><strong>Passenger:</strong> ${booking.name} (${booking.phone})</p><p><strong>Route:</strong> ${booking.pickup} → ${booking.destination}</p><p><strong>New Date/Time:</strong> ${b.date} at ${b.time}</p><p><strong>Service:</strong> ${booking.service}</p>`);
   await Promise.allSettled([patientReschedule,internalReschedule,driverAlert]);
  return json(200,{booking,calendarSync,message:'Booking rescheduled successfully'});
  }
  if(p[0]==='payments'&&method==='POST'){
   const paymentRequest=parseBody(event);
   if(paymentRequest.bookingReference){
    const mockCheck=await query('SELECT status,booking_source,payment_status FROM bookings WHERE reference=$1',[paymentRequest.bookingReference]);
    if(mockCheck.rows[0]&&[mockCheck.rows[0].status,mockCheck.rows[0].booking_source,mockCheck.rows[0].payment_status].some(value=>clean(value).toUpperCase()==='MOCK'))return json(409,{error:'Mock trips cannot collect payment.'});
   }
  }
  if(p.join('/')==='payments/create-intent'&&method==='POST'){
   const b=parseBody(event);required(b,['bookingReference']);const r=await query('SELECT reference,estimated_fare,payment_status FROM bookings WHERE reference=$1',[b.bookingReference]);if(!r.rows[0])return json(404,{error:'Booking not found'});
   const amount=Math.round(Number(r.rows[0].estimated_fare||0)*100);if(amount<50)return json(400,{error:'A valid payment amount is required'});
   const pi=await createStripeIntent(amount,{bookingReference:r.rows[0].reference});await query('UPDATE bookings SET stripe_payment_intent_id=$2,payment_status=$3,updated_at=now() WHERE reference=$1',[r.rows[0].reference,pi.id,'PENDING']);
   return json(200,{clientSecret:pi.client_secret,paymentIntentId:pi.id,amount});
  }
  if(p.join('/')==='payments/stripe/checkout'&&method==='POST'){
   const b=parseBody(event);required(b,['bookingReference']);
   const paymentMode=['deposit','full'].includes(b.paymentMode)?b.paymentMode:'full';
   const r=await query('SELECT reference,email,estimated_fare,payment_status,booking_source,coverage_status FROM bookings WHERE reference=$1',[b.bookingReference]);
   if(!r.rows[0])return json(404,{error:'Booking not found'});
   const totalFare=Number(r.rows[0].estimated_fare||0);
   const chargeAmount=paymentMode==='deposit'?Math.round(Math.round(totalFare*100)/4):Math.round(totalFare*100);
   if(chargeAmount<50)return json(400,{error:'A valid payment amount is required'});
   const depositAmount=paymentMode==='deposit'?chargeAmount/100:totalFare;
   const balanceDue=paymentMode==='deposit'?Math.max(0,totalFare-depositAmount):0;
   const session=await createStripeCheckoutSession(chargeAmount,{bookingReference:r.rows[0].reference,email:r.rows[0].email||undefined,paymentMode,patientApp:b.patientApp===true,facilityPortal:b.facilityPortal===true,productionFacilityPortal:b.productionFacilityPortal===true});
   await query("UPDATE bookings SET stripe_checkout_session_id=$2,payment_status=$3,deposit_amount=$4,balance_due=$5,payer_type=CASE WHEN coverage_status='NOT_COVERED_STANDARD' THEN 'SELF_PAY' ELSE payer_type END,coverage_status=CASE WHEN coverage_status='NOT_COVERED_STANDARD' THEN 'SELF_PAY' ELSE coverage_status END,updated_at=now() WHERE reference=$1",[r.rows[0].reference,session.id,'PENDING',depositAmount,balanceDue]);
   return json(200,{provider:'stripe',url:session.url,sessionId:session.id,amount:chargeAmount,paymentMode});
  }
  if(p.join('/')==='payments/stripe/webhook'&&method==='POST'){
   const sig=event.headers['stripe-signature'];
   if(!sig)return json(400,{error:'Missing stripe-signature header'});
   let stripeEvent;
   try{stripeEvent=verifyStripeWebhookSignature(event.body||'',sig)}catch(err){return json(err.statusCode||400,{error:err.message});}
   if(stripeEvent.type==='checkout.session.completed'){
    const session=stripeEvent.data.object;
    const bookingReference=session.metadata?.bookingReference;
    const paymentMode=session.metadata?.paymentMode||'full';
    if(bookingReference){
     const bRow=await query('SELECT * FROM bookings WHERE reference=$1',[bookingReference]);
     if(bRow.rows[0]){
      const bk=bRow.rows[0];
      const isDeposit=paymentMode==='deposit';
      const newStatus=isDeposit?'DEPOSIT_PAID':'PAID_IN_FULL';
      const updateSql=isDeposit
       ?"UPDATE bookings SET payment_status=$2,deposit_paid_at=now(),status=CASE WHEN status='PENDING_PAYMENT' THEN 'SUBMITTED' ELSE status END,updated_at=now() WHERE reference=$1 RETURNING *"
       :"UPDATE bookings SET payment_status=$2,paid_in_full_at=now(),balance_due=0,status=CASE WHEN status='PENDING_PAYMENT' THEN 'SUBMITTED' ELSE status END,updated_at=now() WHERE reference=$1 RETURNING *";
      const paidBookingResult=await query(updateSql,[bookingReference,newStatus]);
      const paidBooking=paidBookingResult.rows[0]||{...bk,payment_status:newStatus};
      const calendarSync=await syncCalendarLifecycle(paidBooking);
      if(clean(bk.status).toUpperCase()==='PENDING_PAYMENT'){
       const confirmedRow={...paidBooking,status:'SUBMITTED'};
       await autoAssign(confirmedRow);
      }
      await audit('BOOKING',bookingReference,'PAYMENT_RECEIVED',{mode:paymentMode,sessionId:session.id,amount:session.amount_total});
      await sendPaymentTripConfirmation(paidBooking,{paymentMode,amountPaid:Number(session.amount_total||0)/100,balanceDue:Number(paidBooking.balance_due||0)});
      if(!isDeposit){
       await Promise.allSettled([
        process.env.COMPANY_EMAIL?sendEmail(buildEmailRecipients(process.env.COMPANY_EMAIL),`Payment complete: ${bookingReference}`,`<h2>Payment Received</h2><p><strong>Reference:</strong> ${bookingReference}</p><p><strong>Passenger:</strong> ${bk.name}</p><p><strong>Amount:</strong> $${((session.amount_total||0)/100).toFixed(2)}</p>`):Promise.resolve(),
        bk.driver_name?notifyAssignedDriver(paidBooking,{driverName:bk.driver_name,driverScopeId:bk.driver_scope_id}):Promise.resolve()
       ]);
      }
     }
    }
   }
   return json(200,{received:true});
  }
  if(p.join('/')==='payments/square/checkout'&&method==='POST'){
   const b=parseBody(event);required(b,['bookingReference']);
   const r=await query('SELECT reference,email,estimated_fare,payment_status FROM bookings WHERE reference=$1',[b.bookingReference]);
   if(!r.rows[0])return json(404,{error:'Booking not found'});
   const amount=Math.round(Number(r.rows[0].estimated_fare||0)*100);if(amount<50)return json(400,{error:'A valid payment amount is required'});
   const square=await createSquarePaymentLink(amount,{bookingReference:r.rows[0].reference,email:r.rows[0].email||undefined,patientApp:b.patientApp===true,facilityPortal:b.facilityPortal===true,productionFacilityPortal:b.productionFacilityPortal===true});
   await query('UPDATE bookings SET square_payment_link_id=$2,square_order_id=$3,payment_status=$4,updated_at=now() WHERE reference=$1',[r.rows[0].reference,square.payment_link?.id||null,square.payment_link?.order_id||square.related_resources?.orders?.[0]?.id||null,'PENDING']);
   return json(200,{provider:'square',url:square.payment_link?.url,linkId:square.payment_link?.id||null,amount});
  }
  if(p.join('/')==='gps/positions'&&method==='POST'){
   const u=await requireUser(bearer(event),['DRIVER','ADMIN','DISPATCHER']);const b=parseBody(event);required(b,['vehicleUnit','latitude','longitude']);
   const lat=Number(b.latitude),lng=Number(b.longitude);if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180)return json(400,{error:'Invalid coordinates'});
   await query(`INSERT INTO gps_positions(vehicle_unit,driver_scope_id,booking_reference,latitude,longitude,heading,speed_mph,accuracy_m,recorded_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9,now()))`,[b.vehicleUnit,u.scope_id||null,b.bookingReference||null,lat,lng,b.heading||null,b.speedMph||null,b.accuracyM||null,b.recordedAt||null]);
    const unit=clean(b.vehicleUnit);
    const vehicleType=clean(b.vehicleType)||'wheelchair';
    const status=clean(b.status).toUpperCase().replaceAll('-','_')||'EN_ROUTE';
    const updated=await query(`UPDATE vehicles SET latitude=$2,longitude=$3,heading=$4,speed_mph=$5,last_seen_at=now(),updated_at=now() WHERE unit_number=$1`,[unit,lat,lng,b.heading||null,b.speedMph||null]);
    if(updated.rowCount===0){
     await query(`INSERT INTO vehicles(unit_number,vehicle_type,status,latitude,longitude,heading,speed_mph,last_seen_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,now(),now())`,[unit,vehicleType,status,lat,lng,b.heading||null,b.speedMph||null]);
    }
    return json(202,{accepted:true});
  }
  if(p[0]==='auth'&&p[1]==='me'&&method==='GET'){
   try{
    const u=await requireUser(bearer(event));
    return json(200,{user:safeUser(u)});
   }catch(err){
    const session=getFallbackSession(bearer(event));
    if(session){return json(200,{user:safeUser(session.user)});} 
    throw err;
   }
  }
  if(p[0]==='auth'&&p[1]==='logout'&&method==='POST'){const token=bearer(event);if(token){try{await query('UPDATE sessions SET revoked_at=now() WHERE token_digest=$1',[digest(token)]);}catch{}revokeFallbackSession(token);}return json(200,{ok:true})}
  if(p[0]==='auth'&&p[1]==='password-setup'&&method==='POST'){
   const b=parseBody(event);
   const token=clean(b.token);
   const password=String(b.password||'');
   if(!token)return json(400,{error:'Setup token is required'});
   if(password.length<12)return json(400,{error:'Password must be at least 12 characters'});
   const tokenHash=digest(token);
   const pool=getPool();
   const client=await pool.connect();
   let row;
   try{
     const tokenResult=await client.query('SELECT pst.user_id,u.email FROM password_setup_tokens pst JOIN users u ON u.id=pst.user_id WHERE pst.token_digest=$1 AND pst.used_at IS NULL AND pst.expires_at>now() LIMIT 1',[tokenHash]);
     row=tokenResult.rows[0];
     if(!row)return json(400,{error:'This setup link is invalid or expired'});
     const passwordHash=crypto.createHash('sha256').update(password).digest('hex');
     await client.query('BEGIN');
     try{
      await client.query('UPDATE users SET password_hash=$2, active=true, updated_at=now() WHERE id=$1',[row.user_id,passwordHash]);
      await client.query('UPDATE password_setup_tokens SET used_at=now() WHERE token_digest=$1',[tokenHash]);
      await audit('USER',String(row.user_id),'PASSWORD_SET',{email:row.email});
      await client.query('COMMIT');
     }catch(err){
      await client.query('ROLLBACK').catch(()=>{});
      throw err;
     }
   }catch(err){
     throw err;
   }finally{
     client.release();
   }
   return json(200,{ok:true,message:'Password saved'});
  }
  if(p[0]==='auth'&&p[1]==='register'&&method==='POST'){
   await ensureMultiRoleSchema();
   const b=parseBody(event),displayName=clean(b.displayName),email=clean(b.email).toLowerCase(),password=String(b.password||''),phoneDigits=normalizeE164(b.phone),requestedRole=String(b.role||'PATIENT').toUpperCase();
   const publicRoles=['PATIENT','CARETAKER','STAFF','DRIVER','FACILITY','DISPATCHER','BILLING','QA','EXECUTIVE','ADMIN'];
   if(!publicRoles.includes(requestedRole))return json(400,{error:'Select a valid account role'});
   if(displayName.length<2)return json(400,{error:'Your name is required'});
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return json(400,{error:'Enter a valid email address'});
   if(!phoneDigits)return json(400,{error:'Enter a valid international phone number with country code, such as +1 240 555 0101'});
   if(password.length<12)return json(400,{error:'Password must be at least 12 characters'});
   if(b.acceptTerms!==true)return json(400,{error:'Accept the Terms and Privacy Notice to create an account'});
   const existing=await query('SELECT * FROM users WHERE lower(email)=lower($1) LIMIT 1',[email]);
   let u=existing.rows[0]||null;
   if(u&&!verifyPassword(password,String(u.password_hash||'')))return json(409,{error:'An account already exists for this email. Use Sign In or reset your password.'});
   if(!u){
    const orgResult=await query(`SELECT organization_id AS id FROM users WHERE organization_id IS NOT NULL ORDER BY CASE WHEN role='ADMIN' THEN 0 ELSE 1 END,created_at ASC LIMIT 1`)
     .catch(()=>({rows:[]}));
    let orgId=orgResult.rows[0]?.id||null;
    if(!orgId){
     const fallbackOrg=await query('SELECT id FROM organizations ORDER BY created_at ASC LIMIT 1').catch(()=>({rows:[]}));
     orgId=fallbackOrg.rows[0]?.id||null;
    }
    if(!orgId)return json(503,{error:'Account registration is temporarily unavailable while organization setup is completed. Please contact Nexus support.'});
    const created=await query(`INSERT INTO users(id,email,display_name,password_hash,phone,role,active,organization_id,identity_subject,created_at,updated_at)
      VALUES($1,$2,$3,$4,$5,'PATIENT',true,$6,$7,now(),now()) RETURNING *`,
     [crypto.randomUUID(),email,displayName,hashPassword(password),phoneDigits,orgId,crypto.randomUUID()]);
    u=created.rows[0];
   }
   const token=crypto.randomBytes(32).toString('base64url');
   await query(`INSERT INTO user_role_requests(user_id,role,status,reviewed_at) VALUES($1,'PATIENT','APPROVED',now()) ON CONFLICT(user_id,role) DO NOTHING`,[u.id]);
   if(requestedRole!=='PATIENT')await query(`INSERT INTO user_role_requests(user_id,role,status) VALUES($1,$2,'PENDING') ON CONFLICT(user_id,role) DO UPDATE SET status='PENDING',requested_at=now(),reviewed_at=null,reviewed_by=null`,[u.id,requestedRole]);
   await query(`INSERT INTO sessions(token_digest,user_id,active_role,expires_at,ip_address,user_agent) VALUES($1,$2,'PATIENT',now()+interval '8 hours',$3,$4)`,[digest(token),u.id,event.headers['x-forwarded-for']||null,event.headers['user-agent']||null]);
   u.role='PATIENT';u.scope_id=null;u.available_roles=['PATIENT'];
   await audit('USER',String(u.id),'ACCOUNT_REGISTERED',{requestedRole,status:requestedRole==='PATIENT'?'APPROVED':'PENDING'});
   return json(201,{token,user:safeUser(u),roleRequest:requestedRole==='PATIENT'?null:{role:requestedRole,status:'PENDING'},message:requestedRole==='PATIENT'?'Your patient account is ready.':`Your ${requestedRole.toLowerCase()} access request is awaiting administrator verification. Patient access is available now.`});
  }
  if(p[0]==='bookings'&&p[1]&&p[2]==='update'&&method==='POST'){
   const b=parseBody(event);required(b,['name','phone','service','pickup','destination','date','time','appointmentTime']);
   const contacts=bookingContacts(b);b.email=contacts.email;
   const ref=decodeURIComponent(p[1]);
   const phoneDigits=normalizeE164(b.phone);if(!phoneDigits)return json(400,{error:'Enter the phone number used for this booking'});
   const found=await query(`SELECT * FROM bookings WHERE reference=$1 AND regexp_replace(phone,'\\D','','g')=regexp_replace($2,'\\D','','g')`,[ref,phoneDigits]);
   if(!found.rows[0])return json(404,{error:'Booking not found or phone number does not match'});
   if(Object.hasOwn(b,'facilityId')&&clean(b.facilityId)!==clean(found.rows[0].facility_id))return json(409,{error:'Please contact dispatch to change the facility associated with an existing booking.'});
   if(!['PENDING_PAYMENT','PENDING_APPROVAL','SUBMITTED','REQUESTED','SCHEDULED'].includes(clean(found.rows[0].status).toUpperCase()))return json(409,{error:'This trip can no longer be changed online. Please call dispatch.'});
   if(found.rows[0].driver_name||found.rows[0].driver_scope_id)return json(409,{error:'A driver is already assigned. Please call dispatch to change this trip.'});
  const flightInfo=normalizeBookingFlightInfo(b.flightInfo,b.date);
  await ensureBookingFlightSchema();
   if(!b.fareInputs)return json(400,{error:'Current fare inputs are required. Refresh the booking estimate before submitting.'});
   const fareSettings=await readPlatformSettings();
   const [fareBooking]=await TripTiming.hydrate([{...mapBooking(found.rows[0]),...b,vehicleUnit:found.rows[0].vehicle_unit,pickupTime:b.time}],fareSettings,query);
   if(b.fareInputs.routeVerified)NexusRoute.validate(b.fareInputs,fareBooking,fareSettings.organization?.yardAddress);
   const fare=NexusFare.calculateBooking(fareBooking,b.fareInputs,fareSettings).discountedTotal;
  const flightNote=flightInfo?`Airport flight: ${flightInfo.flightNumber||'unspecified'} ${flightInfo.movement.toLowerCase()} at ${flightInfo.airport.name||flightInfo.airport.code||flightInfo.airportName||'selected airport'}${flightInfo.terminal?`, terminal ${flightInfo.terminal}`:''}${flightInfo.gate?`, gate ${flightInfo.gate}`:''} (${flightInfo.terminalSource})`:'';
  const waitingNote=Number(b.waitMinutes)>0?`Additional driver waiting: ${Math.max(0,Number(b.waitMinutes)||0)} min`:'';
  const stopWaitingNote=Array.isArray(b.stopWaitMinutes)&&b.stopWaitMinutes.length?`Expected stop times: ${b.stopWaitMinutes.map((minutes,index)=>`Stop ${index+1}: ${Math.max(0,Number(minutes)||0)} min`).join('; ')}`:'';
  const fareNotes=clean(b.notes).replace(/\s*\|?\s*Fare inputs: \{[^\n|]*\}/g,'').trim();
  const updatedNotes=upsertAppointmentNote([fareNotes,flightNote,waitingNote,stopWaitingNote,`Fare inputs: ${JSON.stringify(b.fareInputs)}`].filter(Boolean).join('\n'),clean(b.appointmentTime));
  const updated=await query(`UPDATE bookings SET name=$2,email=$3,service=$4,pickup=$5,destination=$6,trip_date=$7,trip_time=$8,notes=$9,distance_miles=$10,estimated_duration=$11,estimated_fare=$12,deposit_amount=CASE WHEN requires_deposit THEN $12*.25 ELSE deposit_amount END,balance_due=CASE WHEN requires_deposit THEN $12*.75 ELSE $12 END,flight_info=$13::jsonb,route_fare_inputs=$14::jsonb,trip_type=$15,return_trip_date=$16::date,return_trip_time=$17::time,appointment_date=$18::date,alternate_phone=$19,alternate_email=$20,updated_at=now() WHERE reference=$1 RETURNING *`,[ref,clean(b.name),clean(b.email)||null,clean(b.service),clean(b.pickup),clean(b.destination),b.date,clean(b.time),updatedNotes,b.fareInputs.miles,clean(b.estimatedDuration)||null,fare,flightInfo?JSON.stringify(flightInfo):null,b.fareInputs.routeVerified?JSON.stringify(b.fareInputs):null,fareBooking.tripType||'ONE_WAY',fareBooking.tripType==='ROUND_TRIP'?fareBooking.returnTripDate:null,fareBooking.tripType==='ROUND_TRIP'?fareBooking.returnTripTime||null:null,b.fareInputs.appointmentDate||b.appointmentDate||b.date,Object.hasOwn(b,'alternatePhone')?contacts.alternatePhone:found.rows[0].alternate_phone||null,Object.hasOwn(b,'alternateEmail')?contacts.alternateEmail:found.rows[0].alternate_email||null]);
   await query('INSERT INTO trip_status_history(booking_reference,status,status_label,note,actor) VALUES($1,$2,$3,$4,$5)',[ref,updated.rows[0].status,statusLabel(updated.rows[0].status),'Passenger updated booking details','PASSENGER']);
   await audit('BOOKING',ref,'RIDER_UPDATED',{service:b.service,date:b.date,time:b.time});
   const notifications=await sendTripStakeholderUpdate(found.rows[0],updated.rows[0],{display_name:'Passenger'},'Booking details updated online').catch(()=>({status:'failed'}));
  const calendarSync=await syncCalendarLifecycle(updated.rows[0]);
  return json(200,{booking:mapBooking(updated.rows[0]),notifications,calendarSync,requiresOnlinePayment:Boolean(updated.rows[0].requires_deposit),depositRequired:Boolean(updated.rows[0].requires_deposit),clientMessage:`Booking ${ref} updated. Review the new details and complete payment.`});
  }
  if(p[0]==='auth'&&p[1]==='switch-role'&&method==='POST'){
   await ensureMultiRoleSchema();
   const token=bearer(event),u=await requireUser(token),b=parseBody(event),nextRole=String(b.role||'').toUpperCase();
   if(!u.available_roles?.includes(nextRole))return json(403,{error:'That role is not approved for this account'});
   await query('UPDATE sessions SET active_role=$2 WHERE token_digest=$1 AND revoked_at IS NULL',[digest(token),nextRole]);
   const refreshed=await requireUser(token);await audit('USER',String(u.id),'ROLE_SWITCHED',{from:u.role,to:nextRole});
   return json(200,{user:safeUser(refreshed)});
  }
  if((p[0]==='patient'&&p[1]==='trips'&&p[3]==='return-pickup')||(p[0]==='dispatch'&&p[1]==='return-pickups')){
   // Deploy previews may share database configuration. Never write return requests from test mode.
   if(isTestMode())return json(503,{error:'Return pickup requests are disabled in this preview. Use isolated regression fixtures.'});
   const response=await require('./_shared/patient-return-pickups.cjs').createHandler({query,requireUser,bearer,json,audit,notifyDispatch:request=>sendTeamsAlert('Return pickup requested: '+String(request.reference).replace(/[^a-zA-Z0-9_-]/g,'')+' — '+String(request.requestedAt),'Return pickup request — Nexus Dispatch'),notifyPatient:async request=>{
    const result=await query(`SELECT u.email,u.phone,pr.communication_preference FROM bookings b JOIN users u ON u.id=b.patient_user_id
      LEFT JOIN patient_transport_preferences pr ON pr.user_id=u.id
      WHERE b.reference=$1 AND u.id=$2::uuid AND u.active=true AND upper(b.status) NOT IN ('CANCELLED','NO_SHOW')`,[request.reference,request.requestedBy]);
    const recipient=result.rows[0];if(!recipient||isTestMode())return {status:'skipped'};
    const preference=String(recipient.communication_preference||'').toUpperCase();
    const message='Nexus Medical Transit: Dispatch has acknowledged your return pickup request. Pickup timing is not yet confirmed. Check your patient app or call (888) 639-5766.';
    if(preference==='SMS'&&recipient.phone)return sendSms(recipient.phone,message+' Reply STOP to opt out.');
    if(preference==='EMAIL'&&recipient.email)return sendEmail(recipient.email,'Your Nexus ride request update',PatientNotify.emailShell({},'<p>'+PatientNotify.esc(message)+'</p>'));
    return {status:'skipped'};
   }})(event,p,method);
   if(response)return response;
  }
  if(p[0]==='patient'&&p[1]==='dashboard'&&method==='GET'){
   const u=await requireUser(bearer(event),['PATIENT']);
   await ensurePatientPreferencesSchema();
   const patientPhone=String(u.phone||'').replace(/\D/g,'');
   const phoneVariants=patientPhone.length===11&&patientPhone.startsWith('1')?[patientPhone,patientPhone.slice(1)]:[patientPhone];
   const bookingWhere=patientPhone
    ? `patient_user_id=$3::uuid OR (patient_user_id IS NULL AND (lower(email)=lower($1) OR regexp_replace(phone,'\\D','','g')=ANY($2::text[])))`
    : 'patient_user_id=$2::uuid OR (patient_user_id IS NULL AND lower(email)=lower($1))';
   const bookingParams=patientPhone?[u.email,phoneVariants,u.id]:[u.email,u.id];
   const [preferencesResult,bookingsResult]=await Promise.all([
    query('SELECT * FROM patient_transport_preferences WHERE user_id=$1 LIMIT 1',[u.id]),
    query(`SELECT * FROM bookings WHERE ${bookingWhere} ORDER BY trip_date DESC,trip_time DESC LIMIT 250`,bookingParams)
   ]);
   const preferenceRow=preferencesResult.rows[0]||{};
   const trips=await Promise.all((await mapBookingsWithIntakeAudit(bookingsResult.rows)).map(mapPatientBooking));
   const pickupRequests=await query('SELECT r.booking_reference,r.requested_at,r.acknowledged_at FROM patient_return_pickups r JOIN bookings b ON b.reference=r.booking_reference WHERE b.patient_user_id=$1::uuid',[u.id]).catch(error=>{if(error.code==='42P01')return {rows:[]};throw error;});
   const pickupByRef=new Map(pickupRequests.rows.map(row=>[row.booking_reference,row]));
   const ownedRefs=new Set(bookingsResult.rows.filter(row=>String(row.patient_user_id)===String(u.id)&&!row.duplicate_of).map(row=>row.reference));
   const todayEastern=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
   for(const trip of trips){
    const request=pickupByRef.get(trip.reference);
    if(request)trip.returnPickupRequest={status:request.acknowledged_at?'ACKNOWLEDGED':'REQUESTED',requestedAt:request.requested_at,acknowledgedAt:request.acknowledged_at};
    trip.returnPickupEligible=ownedRefs.has(trip.reference)&&String(trip.tripType).toUpperCase()==='ROUND_TRIP'&&!trip.returnTripTime&&String(trip.returnTripDate||trip.date).slice(0,10)===todayEastern&&/^(arrived|in-transit|completed|delivered)$/i.test(trip.status);
   }
   const inactiveStatuses=new Set(['COMPLETED','CANCELLED','NO_SHOW','DELIVERED']);
   const upcoming=trips
    .filter(trip=>!inactiveStatuses.has(String(trip.status||'').toUpperCase())&&String(trip.date||trip.tripDate||trip.trip_date||'')>=new Date().toISOString().slice(0,10))
    .sort((a,b)=>`${a.date||a.tripDate||a.trip_date||''} ${a.time||a.tripTime||a.trip_time||''}`.localeCompare(`${b.date||b.tripDate||b.trip_date||''} ${b.time||b.tripTime||b.trip_time||''}`));
   return json(200,{
    user:safeUser(u),
    preferences:{mobilityType:normalizeBariatricService(preferenceRow.mobility_type||'AMBULATORY').toUpperCase(),remainsInWheelchair:!!preferenceRow.remains_in_wheelchair,transferAssistance:!!preferenceRow.transfer_assistance,oxygenRequired:!!preferenceRow.oxygen_required,preferredLanguage:preferenceRow.preferred_language||'',communicationPreference:preferenceRow.communication_preference||'SMS',defaultPickup:preferenceRow.default_pickup||'',accessibilityNotes:preferenceRow.accessibility_notes||''},
    nextRide:upcoming[0]||null,
    recentRides:trips
   });
  }
  if(p[0]==='patient'&&p[1]==='preferences'&&method==='GET'){
   const u=await requireUser(bearer(event),['PATIENT']);await ensurePatientPreferencesSchema();
   const result=await query('SELECT * FROM patient_transport_preferences WHERE user_id=$1 LIMIT 1',[u.id]),row=result.rows[0]||{};
   return json(200,{preferences:{mobilityType:normalizeBariatricService(row.mobility_type||'AMBULATORY').toUpperCase(),remainsInWheelchair:!!row.remains_in_wheelchair,transferAssistance:!!row.transfer_assistance,oxygenRequired:!!row.oxygen_required,preferredLanguage:row.preferred_language||'',communicationPreference:row.communication_preference||'SMS',defaultPickup:row.default_pickup||'',accessibilityNotes:row.accessibility_notes||''}});
  }
  if(p[0]==='patient'&&p[1]==='preferences'&&method==='PATCH'){
   const u=await requireUser(bearer(event),['PATIENT']),b=parseBody(event);await ensurePatientPreferencesSchema();
   const mobilityType=normalizeBariatricService(b.mobilityType||'AMBULATORY').toUpperCase(),communicationPreference=String(b.communicationPreference||'SMS').toUpperCase();
   if(!['AMBULATORY','WHEELCHAIR','BRODA','STRETCHER','BARIATRIC'].includes(mobilityType))return json(400,{error:'Select a valid mobility type'});
   if(!['SMS','VOICE','EMAIL'].includes(communicationPreference))return json(400,{error:'Select a valid communication preference'});
   const result=await query(`INSERT INTO patient_transport_preferences(user_id,mobility_type,remains_in_wheelchair,transfer_assistance,oxygen_required,preferred_language,communication_preference,default_pickup,accessibility_notes,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now()) ON CONFLICT(user_id) DO UPDATE SET mobility_type=EXCLUDED.mobility_type,remains_in_wheelchair=EXCLUDED.remains_in_wheelchair,transfer_assistance=EXCLUDED.transfer_assistance,oxygen_required=EXCLUDED.oxygen_required,preferred_language=EXCLUDED.preferred_language,communication_preference=EXCLUDED.communication_preference,default_pickup=EXCLUDED.default_pickup,accessibility_notes=EXCLUDED.accessibility_notes,updated_at=now() RETURNING *`,[u.id,mobilityType,b.remainsInWheelchair===true,b.transferAssistance===true,b.oxygenRequired===true,clean(b.preferredLanguage)||null,communicationPreference,clean(b.defaultPickup)||null,clean(b.accessibilityNotes)||null]);
   await audit('PATIENT_PREFERENCES',String(u.id),'UPDATED',{mobilityType,communicationPreference});
   return json(200,{preferences:result.rows[0],message:'Your transportation preferences will be used as defaults for future rides.'});
  }
  if(p[0]==='auth'&&p[1]==='login'&&method==='POST'){
   try{
     const b=parseBody(event);
     console.log('[LOGIN] Email:', b.email?.substring(0,10)+'...');
     const fallbackUser=getFallbackUser(b.email, b.password);
     if(fallbackUser){
       const token=createFallbackSession(fallbackUser);
       return json(200,{token,user:safeUser(fallbackUser)});
     }
     try{
       const r=await query('SELECT * FROM users WHERE lower(email)=lower($1) AND active=true',[b.email||'']);
       let u=r.rows[0];
       if(!u){
         try{
           const restored=await ensureDefaultUserForEmail(query, b.email||'');
           if(restored){
             const restoredRows=await query('SELECT * FROM users WHERE lower(email)=lower($1) AND active=true',[b.email||'']);
             u=restoredRows.rows[0];
           }
         }catch(restoreErr){
           console.warn('[LOGIN] Default-user restore skipped:', restoreErr?.message||restoreErr);
         }
       }
       if(!u){console.log('[LOGIN] User not found or inactive'); return json(401,{error:'Invalid credentials'});}
       console.log('[LOGIN] User found:', u.email, 'role:', u.role);
       
       const supplied=hashPassword(String(b.password||''));
       console.log('[LOGIN] Hash length supplied:', supplied.length, 'stored:', String(u.password_hash).length);
       
       if(!verifyPassword(String(b.password||''), String(u.password_hash))){console.log('[LOGIN] Password mismatch'); return json(401,{error:'Invalid credentials'});}
       console.log('[LOGIN] Password verified');
      if(u.must_change_password&&u.password_reset_expires){
        const expiryTs=new Date(u.password_reset_expires).getTime();
        if(Number.isFinite(expiryTs)&&Date.now()>expiryTs){
          return json(403,{error:'Temporary password expired. Contact admin for a new temporary password.',code:'TEMP_PASSWORD_EXPIRED'});
        }
      }
       
       const token=crypto.randomBytes(32).toString('base64url');
       await query(`INSERT INTO sessions(token_digest,user_id,expires_at,ip_address,user_agent) VALUES($1,$2,now()+interval '8 hours',$3,$4)`,[digest(token),u.id,event.headers['x-forwarded-for']||null,event.headers['user-agent']||null]);
       console.log('[LOGIN] Session created');
       
       await audit('USER',String(u.id),'LOGIN',{role:u.role});
       console.log('[LOGIN] Audit logged');
       const sessionUser=await requireUser(token);
       return json(200,{token,user:safeUser(sessionUser)});
     }catch(err){
       console.error('[LOGIN] Error:', err.message, err.stack);
       throw err;
     }
   }catch(err){
     console.error('[LOGIN] Error:', err.message, err.stack);
     throw err;
   }
  }
  // Forgot password — send reset link via email
  if(p[0]==='auth'&&p[1]==='forgot-password'&&method==='POST'){
    await ensurePasswordResetColumns();
   const b=parseBody(event),email=clean(b.email).toLowerCase();
   if(!email)return json(400,{error:'Email is required'});
   if(email===DemoAccount.EMAIL&&!await DemoAccount.claimRecovery(query,event))return json(429,{error:'Too many reset requests. Try again in 30 minutes or ask an administrator to issue a demo password.'});
   const emailServiceReady=Email.isConfigured();
   if(!emailServiceReady){
    return json(200,{message:'Password reset email service is temporarily unavailable. Call (888) 639-5766 for immediate access reset.'});
   }
   const r=await query('SELECT id,email,role FROM users WHERE lower(email)=$1 AND active=true',[email]);
   // Always return success to prevent email enumeration
   if(r.rows[0]){
    const resetToken=crypto.randomBytes(32).toString('base64url');
    const expires=new Date(Date.now()+60*60*1000); // 1 hour
    await query('UPDATE users SET password_reset_token=$1,password_reset_expires=$2,password_reset_used=false,updated_at=now() WHERE id=$3',[resetToken,expires.toISOString(),r.rows[0].id]);
    const base=String(process.env.SITE_URL||process.env.URL||'https://nexusmt.com').replace(/\/$/,'');
    const isDriver=r.rows[0].role==='DRIVER';
    const resetUrl=isDriver
      ?`${base}/driver-app.html?action=reset&token=${encodeURIComponent(resetToken)}`
      :email===DemoAccount.EMAIL?`${base}/facility-demo.html?action=reset&token=${encodeURIComponent(resetToken)}`
      :`${base}/livecare.html?action=reset&token=${encodeURIComponent(resetToken)}`;
    try{
     await sendEmail(r.rows[0].email,'Reset your Nexus password',
       `<div style="font-family:sans-serif;max-width:520px;margin:0 auto">
        <h2 style="color:#082f49">Reset your password</h2>
        <p>We received a request to reset your Nexus Medical Transit password.</p>
        <p style="margin:24px 0"><a href="${resetUrl}" style="background:#d61f1f;color:#fff;padding:13px 22px;border-radius:10px;text-decoration:none;font-weight:700">Reset Password</a></p>
        <p style="color:#666;font-size:13px">This link expires in 1 hour. If you did not request this, you can ignore this email.</p>
        <p style="color:#666;font-size:13px">Or copy this link: ${resetUrl}</p>
       </div>`
     );
    }catch(err){
     console.error('[FORGOT_PASSWORD] Email delivery failed:', err?.message||err);
     return json(200,{message:'Password reset request received, but email delivery is delayed. Call (888) 639-5766 for immediate credential reset.'});
    }
   }
   return json(200,{message:'If that email is registered you will receive a reset link shortly.'});
  }
  // Reset password via token
  if(p[0]==='auth'&&p[1]==='reset-password'&&method==='POST'){
    await ensurePasswordResetColumns();
   const b=parseBody(event);
   const token=clean(b.token);
   const newPass=String(b.newPassword||'');
   if(!token||!newPass)return json(400,{error:'Token and new password are required'});
   if(newPass.length<8||newPass.length>256||!newPass.trim())return json(400,{error:'Password must be between 8 and 256 characters'});
   const newHash=crypto.createHash('sha256').update(newPass).digest('hex');
   const r=await query('UPDATE users SET password_hash=$1,must_change_password=false,password_reset_token=null,password_reset_expires=null,password_reset_used=true,updated_at=now() WHERE password_reset_token=$2 AND password_reset_used=false AND password_reset_expires>now() AND active=true RETURNING id,role',[newHash,token]);
   if(!r.rows[0])return json(400,{error:'Reset link is invalid or has expired. Please request a new one.'});
   await audit('USER',r.rows[0].id,'PASSWORD_RESET',{via:'token'});
   return json(200,{message:'Password updated successfully. You can now sign in.'});
  }
  // Change password (authenticated — first-time or in-app change)
  if(p[0]==='auth'&&p[1]==='change-password'&&method==='POST'){
    await ensurePasswordResetColumns();
   const u=await requireUser(bearer(event));
   const b=parseBody(event);
   const newPass=clean(b.newPassword);
   if(!newPass||newPass.length<8)return json(400,{error:'New password must be at least 8 characters'});
   // If not a forced change, verify current password
   if(!u.must_change_password){
    const current=clean(b.currentPassword);
    if(!current)return json(400,{error:'Current password is required'});
    const supplied=crypto.createHash('sha256').update(current).digest('hex');
    if(!crypto.timingSafeEqual(Buffer.from(supplied,'hex'),Buffer.from(String(u.password_hash),'hex')))
     return json(401,{error:'Current password is incorrect'});
   }
   const newHash=crypto.createHash('sha256').update(newPass).digest('hex');
  await query('UPDATE users SET password_hash=$1,must_change_password=false,password_reset_expires=null,updated_at=now() WHERE id=$2',[newHash,u.id]);
   await audit('USER',u.id,'PASSWORD_CHANGED',{forced:!!u.must_change_password});
   return json(200,{message:'Password updated successfully.'});
  }
  if(p[0]==='portal'&&p[1]==='trips'&&method==='GET'){
   try{
     const u=await requireUser(bearer(event));
     let sql='SELECT * FROM bookings',params=[];
     if(u.role==='CARETAKER')return json(200,{trips:await Promise.all((await require('./_shared/caretaker-access.cjs').listTrips(u.id)).map(mapPatientBooking))});
     if(u.role==='FACILITY'){sql+=' WHERE facility_id = ANY($1::text[])';params=[await facilityCodesForUser(query,u)]}
     else if(u.role==='DRIVER'){sql+=' WHERE driver_user_id=$2::uuid OR (driver_user_id IS NULL AND driver_scope_id=$1)';params=[u.scope_id,u.id]}
     else if(u.role==='PATIENT'){
      const patientPhone=String(u.phone||'').replace(/\D/g,'');
      const phoneVariants=patientPhone.length===11&&patientPhone.startsWith('1')?[patientPhone,patientPhone.slice(1)]:[patientPhone];
      sql+=patientPhone?` WHERE patient_user_id=$3::uuid OR (patient_user_id IS NULL AND (lower(email)=lower($1) OR regexp_replace(phone,'\\D','','g')=ANY($2::text[])))`:' WHERE patient_user_id=$2::uuid OR (patient_user_id IS NULL AND lower(email)=lower($1))';
      params=patientPhone?[u.email,phoneVariants,u.id]:[u.email,u.id];
     }
     else if(!['ADMIN','DISPATCHER','EXECUTIVE','BILLING','QA'].includes(u.role))return json(403,{error:'Insufficient permission'});
     sql+=' ORDER BY trip_date DESC, trip_time DESC LIMIT 250';
     console.log('[TRIPS] Query:', sql, 'Params:', params, 'Role:', u.role);
     const r=await query(sql,params);
     console.log('[TRIPS] Found', r.rowCount, 'trips');
     const trips=await mapBookingsWithIntakeAudit(r.rows);
     return json(200,{trips});
   }catch(err){
     console.error('[TRIPS] Error:', err.message, err.stack);
     throw err;
   }
  }
  if(p[0]==='admin'&&p[1]==='bookings'&&!p[2]&&method==='GET'){
   await requireUser(bearer(event),['ADMIN','DISPATCHER','EXECUTIVE','BILLING','QA']);
   const r=await query('SELECT * FROM bookings ORDER BY trip_date DESC,trip_time DESC LIMIT 500');
   const bookings=await mapBookingsWithIntakeAudit(r.rows);
   return json(200,{bookings});
  }
    if(p[0]==='admin'&&p[1]==='bookings'&&p[2]==='purge-demo'&&method==='POST'){
    const u=await requireUser(bearer(event),['ADMIN']);
    const body=parseBody(event);
    const dryRun=Boolean(body?.dryRun);
    const candidateQuery=`
     SELECT reference
     FROM bookings
     WHERE reference ~* '^NMT(?:-DRV)?-DEMO-'
       OR upper(COALESCE(booking_source,'')) IN ('DEMO','LOCAL','TEST')
       OR upper(COALESCE(name,'')) LIKE '%DEMO RIDER%'
       OR upper(COALESCE(name,'')) LIKE 'FLETCHER DEMO%'
       OR upper(COALESCE(name,'')) LIKE 'PREVIEW RIDER%'
       OR upper(COALESCE(notes,'')) LIKE '%DEMO%'
       OR upper(COALESCE(notes,'')) LIKE '%LOCAL PREVIEW%'
     ORDER BY reference
    `;
    const candidates=await query(candidateQuery);
    const references=(candidates.rows||[]).map((row)=>clean(row.reference)).filter(Boolean);
    if(dryRun){
     return json(200,{dryRun:true,matched:references.length,references:references.slice(0,200)});
    }
    if(!references.length){
     await audit('BOOKING','DEMO_PURGE','RUN',{actor:u.email||u.display_name||'ADMIN',deleted:0});
     return json(200,{dryRun:false,deleted:0,references:[]});
    }
    const deleted=await query('DELETE FROM bookings WHERE reference = ANY($1::text[]) RETURNING reference',[references]);
    const deletedRefs=(deleted.rows||[]).map((row)=>clean(row.reference)).filter(Boolean);
    await audit('BOOKING','DEMO_PURGE','RUN',{actor:u.email||u.display_name||'ADMIN',deleted:deletedRefs.length,references:deletedRefs.slice(0,200)});
    return json(200,{dryRun:false,deleted:deletedRefs.length,references:deletedRefs.slice(0,200)});
    }
    if(p[0]==='admin'&&p[1]==='bookings'&&p[2]==='prune'&&method==='POST'){
     const u=await requireUser(bearer(event),['ADMIN']);
     const body=parseBody(event);
     const dryRun=Boolean(body?.dryRun);
     const keepNamesRaw=Array.isArray(body?.keepNames)?body.keepNames:[];
     const keepReferencesRaw=Array.isArray(body?.keepReferences)?body.keepReferences:[];
     const keepNames=keepNamesRaw.map((x)=>clean(x).toLowerCase()).filter(Boolean);
     const keepReferences=keepReferencesRaw.map((x)=>clean(x)).filter(Boolean);
     if(!keepNames.length&&!keepReferences.length)return json(400,{error:'Provide keepNames and/or keepReferences'});

     const candidates=await query('SELECT reference,name FROM bookings ORDER BY trip_date DESC, trip_time DESC, reference DESC');
     const toDelete=[];
     const toKeep=[];
     for(const row of candidates.rows||[]){
      const reference=clean(row.reference);
      const nameNorm=clean(row.name).toLowerCase();
      const keepByRef=keepReferences.includes(reference);
      const keepByName=keepNames.includes(nameNorm);
      if(keepByRef||keepByName)toKeep.push(reference);
      else toDelete.push(reference);
     }

     if(dryRun){
      return json(200,{dryRun:true,total:candidates.rowCount||0,keep:toKeep.length,delete:toDelete.length,keepReferences:toKeep.slice(0,200),deleteReferences:toDelete.slice(0,200)});
     }

     if(!toDelete.length){
      await audit('BOOKING','PRUNE','RUN',{actor:u.email||u.display_name||'ADMIN',deleted:0,kept:toKeep.length});
      return json(200,{dryRun:false,total:candidates.rowCount||0,deleted:0,kept:toKeep.length,keepReferences:toKeep.slice(0,200),deleteReferences:[]});
     }

     const deleted=await query('DELETE FROM bookings WHERE reference = ANY($1::text[]) RETURNING reference',[toDelete]);
     const deletedRefs=(deleted.rows||[]).map((row)=>clean(row.reference)).filter(Boolean);
     await audit('BOOKING','PRUNE','RUN',{actor:u.email||u.display_name||'ADMIN',deleted:deletedRefs.length,kept:toKeep.length,keepNames:keepNamesRaw,keepReferences});
     return json(200,{dryRun:false,total:candidates.rowCount||0,deleted:deletedRefs.length,kept:toKeep.length,keepReferences:toKeep.slice(0,200),deleteReferences:deletedRefs.slice(0,200)});
    }
  if(p[0]==='admin'&&p[1]==='bookings'&&p[2]&&p[3]==='attachments'&&!p[4]&&method==='GET'){
   await requireUser(bearer(event),['ADMIN','DISPATCHER','EXECUTIVE','BILLING','QA']);
   await ensureBookingAttachmentsTable();
   const ref=decodeURIComponent(p[2]);
   const rows=await query(`SELECT id,file_name,mime_type,octet_length(decode(content_base64,'base64')) AS size_bytes,created_at FROM booking_attachments WHERE booking_reference=$1 ORDER BY created_at DESC`,[ref]).catch(()=>({rows:[]}));
   const attachments=(rows.rows||[]).map((row)=>({
    id:row.id,
    fileName:row.file_name,
    mimeType:row.mime_type||'application/octet-stream',
    sizeBytes:row.size_bytes!=null?Number(row.size_bytes):null,
    createdAt:row.created_at,
    downloadPath:`/api/admin/bookings/${encodeURIComponent(ref)}/attachments/${row.id}`
   }));
   return json(200,{reference:ref,attachments});
  }
  if(p[0]==='admin'&&p[1]==='bookings'&&p[2]&&p[3]==='attachments'&&p[4]&&method==='GET'){
   await requireUser(bearer(event),['ADMIN','DISPATCHER','EXECUTIVE','BILLING','QA']);
   await ensureBookingAttachmentsTable();
   const ref=decodeURIComponent(p[2]);
   const attachmentId=Number(p[4]);
   if(!Number.isFinite(attachmentId)||attachmentId<=0)return json(400,{error:'Invalid attachment id'});
   const result=await query(`SELECT file_name,mime_type,content_base64 FROM booking_attachments WHERE booking_reference=$1 AND id=$2 LIMIT 1`,[ref,attachmentId]);
   const row=result.rows?.[0];
   if(!row)return json(404,{error:'Attachment not found'});
   const mimeType=clean(row.mime_type||'application/octet-stream',160);
   const fileName=clean(row.file_name||`attachment-${attachmentId}`,180);
   const binary=Buffer.from(String(row.content_base64||''),'base64');
   return {
    statusCode:200,
    isBase64Encoded:true,
    headers:{
     'Content-Type':mimeType,
     'Content-Disposition':`inline; filename="${fileName.replace(/"/g,'')}"`,
     'Cache-Control':'no-store'
    },
    body:binary.toString('base64')
   };
  }
  if(p[0]==='admin'&&p[1]==='bookings'&&p[2]&&p[3]==='route-fare-inputs'&&method==='POST'){
   await requireUser(bearer(event),['ADMIN','DISPATCHER']);
   const ref=decodeURIComponent(p[2]),body=parseBody(event),settings=await readPlatformSettings();
   const client=await getPool().connect();
   let updated;
   try{
    await client.query('BEGIN');
    const found=await client.query('SELECT * FROM bookings WHERE reference=$1 FOR UPDATE',[ref]);
    if(!found.rows[0])throw Object.assign(Error('Booking not found'),{statusCode:404});
    if(found.rows[0].duplicate_of)throw Object.assign(Error('This record is a duplicate. Open '+found.rows[0].duplicate_of+' instead.'),{statusCode:409});
    const booking=mapBooking(found.rows[0]),inputs=body.routeFareInputs;
    try{NexusRoute.validate(inputs,{...booking,...NexusFare.resolveTripSchedule(booking)},settings.organization?.yardAddress);}catch(error){throw Object.assign(error,{statusCode:400});}
    await client.query(`INSERT INTO fare_route_cache(route_key,inputs) VALUES($1,$2::jsonb) ON CONFLICT(route_key) DO UPDATE SET inputs=EXCLUDED.inputs,updated_at=now()`,[RouteFares.cacheKey(booking,settings.organization?.yardAddress),JSON.stringify(inputs)]);
    updated=await client.query('UPDATE bookings SET route_fare_inputs=$2::jsonb,distance_miles=$3,estimated_duration=$4,updated_at=now() WHERE reference=$1 RETURNING *',[ref,JSON.stringify(inputs),inputs.miles,Math.ceil(inputs.durationMinutes)+' min']);
    await client.query('COMMIT');
   }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
   return json(200,{booking:withCurrentEstimate(mapBooking(updated.rows[0]),settings)});
  }
  if(p[0]==='admin'&&p[1]==='bookings'&&p[2]&&method==='GET'){
   await requireUser(bearer(event),['ADMIN','DISPATCHER','EXECUTIVE','BILLING','QA']);
   const ref=decodeURIComponent(p[2]);
   const r=await query('SELECT * FROM bookings WHERE reference=$1 LIMIT 1',[ref]);
   if(!r.rows[0])return json(404,{error:'Booking not found'});
  const intake=await query(`SELECT id,submission_method,source_message_id,source_received_at,patient_name,referral_id,crm_reference,parse_source_method,parsed_payload,broker_quoted_rate,created_at,updated_at FROM broker_requests WHERE booking_reference=$1 ORDER BY created_at DESC LIMIT 1`,[ref]).catch(()=>({rows:[]}));
   const sourceAttachmentCount=await query('SELECT COUNT(*)::int AS count FROM booking_attachments WHERE booking_reference=$1',[ref]).catch(()=>({rows:[{count:0}]}));
   const intakeRow=intake.rows?.[0]||null;
   const intakeAudit=intakeRow?{
    requestId:intakeRow.id,
    submissionMethod:intakeRow.submission_method||null,
    sourceMessageId:intakeRow.source_message_id||null,
    sourceReceivedAt:intakeRow.source_received_at||null,
      patientName:intakeRow.patient_name||null,
      referralId:intakeRow.referral_id||null,
      crmReference:intakeRow.crm_reference||null,
      parseSourceMethod:intakeRow.parse_source_method||null,
      parsedPayload:intakeRow.parsed_payload||null,
      brokerQuotedRate:intakeRow.broker_quoted_rate!=null?Number(intakeRow.broker_quoted_rate):null,
    sourceAttachmentCount:Number(sourceAttachmentCount.rows?.[0]?.count||0),
    createdAt:intakeRow.created_at||null,
    updatedAt:intakeRow.updated_at||null
   }:null;
  const mappedBooking=mapBooking(r.rows[0]);
  if(intakeRow&&mappedBooking.brokerQuotedRate==null&&intakeRow.broker_quoted_rate!=null){
   mappedBooking.brokerQuotedRate=Number(intakeRow.broker_quoted_rate);
  }
  if(intakeRow&&!mappedBooking.pickupTime){
   const parsedPayload=intakeRow.parsed_payload&&typeof intakeRow.parsed_payload==='object'?intakeRow.parsed_payload:{};
   const intakePickupTime=normalizeOptionalTripTime(parsedPayload.pickup_time||'');
   if(intakePickupTime)mappedBooking.pickupTime=intakePickupTime;
  }
  mappedBooking.intakePayload=intakeAudit?.parsedPayload||{};
  // Staff-only field (this route is role-gated): the recorded customer
  // message results, so Dispatch can show what the patient was sent.
  mappedBooking.notificationStatus=r.rows[0].notification_status||null;
  const estimateSettings=await readPlatformSettings();
  const [routedBooking]=await RouteFares.hydrate([mappedBooking],estimateSettings,query);
  const [timedBooking]=await TripTiming.hydrate([routedBooking],estimateSettings,query);
  const estimatedBooking=withCurrentEstimate(timedBooking,estimateSettings);
  const [staffBooking]=await TripTiming.loadInstructions([estimatedBooking],query);
  return json(200,{booking:staffBooking,intakeAudit});
  }
  if(p[0]==='admin'&&p[1]==='bookings'&&p[2]&&p[3]==='resend-confirmation'&&method==='POST'){
   const u=await requireUser(bearer(event),['ADMIN','DISPATCHER','EXECUTIVE','BILLING','QA']);
   const ref=decodeURIComponent(p[2]);
   const r=await query('SELECT * FROM bookings WHERE reference=$1 LIMIT 1',[ref]);
   if(!r.rows[0])return json(404,{error:'Booking not found'});
   if(ref.startsWith('MOCK-')||clean(r.rows[0].status).toUpperCase()==='MOCK')return json(409,{error:'Mock trips do not send customer messages'});
   const booking=mapBooking(r.rows[0]);
   // Patient copy only — the resend never re-sends the internal ops copies.
   const patient=await sendPatientNotification(booking,buildPatientConfirmation(booking));
   let existing=r.rows[0].notification_status;
   if(typeof existing==='string'){try{existing=JSON.parse(existing);}catch{existing=null;}}
   existing=existing&&typeof existing==='object'?existing:{};
   const confirmationResent={at:new Date().toISOString(),sms:patient.sms?.status||'unknown',email:patient.email?.status||'unknown'};
   const patch={
    sms:{...(existing.sms||{}),patient:patient.sms,status:patient.sms?.status==='sent'||existing.sms?.internal?.status==='sent'?'sent':(patient.sms?.status||existing.sms?.status||'unknown')},
    email:{...(existing.email||{}),patient:patient.email,status:patient.email?.status==='sent'||existing.email?.internal?.status==='sent'?'sent':(patient.email?.status||existing.email?.status||'unknown')},
    confirmationResent
   };
   await query(`UPDATE bookings SET notification_status=COALESCE(notification_status,'{}')::jsonb || $2::jsonb,updated_at=now() WHERE reference=$1`,[ref,JSON.stringify(patch)]);
   await audit('BOOKING',ref,'CONFIRMATION_RESENT',{actor:u.email||u.display_name||u.role,sms:confirmationResent.sms,email:confirmationResent.email});
   return json(200,{notificationStatus:{...existing,...patch},confirmationResent,result:{sms:patient.sms,email:patient.email}});
  }
  if(p[0]==='admin'&&p[1]==='bookings'&&p[2]&&method==='DELETE'){
   const u=await requireUser(bearer(event),['ADMIN','DISPATCHER']);
   const ref=decodeURIComponent(p[2]);
   const current=await query('SELECT * FROM bookings WHERE reference=$1 LIMIT 1',[ref]);
   if(!current.rows[0])return json(404,{error:'Booking not found'});

   await query('DELETE FROM trip_status_history WHERE booking_reference=$1',[ref]).catch(()=>{});
   await query('DELETE FROM booking_attachments WHERE booking_reference=$1',[ref]).catch(()=>{});
   const deleted=await query('DELETE FROM bookings WHERE reference=$1 RETURNING *',[ref]);
   if(!deleted.rows[0])return json(404,{error:'Booking not found'});

   await audit('BOOKING',ref,'DELETED',{
    actor:u.display_name||u.email||u.role,
    role:u.role,
    previousStatus:current.rows[0].status||null,
    bookingSource:current.rows[0].booking_source||null
   });

   return json(200,{deleted:true,reference:ref});
  }
  if(p[0]==='admin'&&p[1]==='analytics'&&p[2]==='revenue'&&method==='GET'){
   const u=await requireUser(bearer(event),['ADMIN','EXECUTIVE','BILLING']);
   const {start,end,groupBy}=parseAnalyticsRange(event);
   const analytics=await getRevenueAnalytics(start,end,groupBy);
   await audit('REPORT','revenue-analytics','VIEWED',{start,end,groupBy,role:u.role});
   return json(200,analytics);
  }
  if(p[0]==='admin'&&p[1]==='analytics'&&p[2]==='revenue-export'&&method==='GET'){
   const u=await requireUser(bearer(event),['ADMIN','EXECUTIVE','BILLING']);
   const {start,end}=parseAnalyticsRange(event);
   const exportRows=await query(`
    SELECT
     reference,trip_date,trip_time,service,booking_source,status,payment_status,
     COALESCE(estimated_fare,0) AS estimated_fare,
     COALESCE(deposit_amount,0) AS deposit_amount,
     COALESCE(balance_due,0) AS balance_due,
     COALESCE(cancellation_fee_amount,0) AS cancellation_fee_amount,
     COALESCE(driver_name,'') AS driver_name,
     COALESCE(vehicle_unit,'') AS vehicle_unit
    FROM bookings
    WHERE trip_date >= $1 AND trip_date <= $2
    ORDER BY trip_date DESC, trip_time DESC, reference DESC
   `,[start,end]);
   await audit('REPORT','revenue-export','EXPORTED',{start,end,rowCount:exportRows.rowCount,role:u.role});
   return {statusCode:200,headers:{'Content-Type':'text/csv','Content-Disposition':`attachment; filename=revenue-export-${start}-to-${end}.csv`},body:toRevenueExportCsv(exportRows.rows)};
  }
  if(p[0]==='admin'&&p[1]==='analytics'&&p[2]==='cost'&&method==='GET'){
   const u=await requireUser(bearer(event),['ADMIN']);
   const options=parseCostAnalyzerRange(event);
   const analytics=await getCostAnalyzerAnalytics(options);
   await audit('REPORT','cost-analyzer','VIEWED',{start:options.start,end:options.end,groupBy:options.groupBy,limit:options.limit,role:u.role});
   return json(200,analytics);
  }
  if(p[0]==='admin'&&p[1]==='analytics'&&p[2]==='cost-export'&&method==='GET'){
   const u=await requireUser(bearer(event),['ADMIN']);
   const options=parseCostAnalyzerRange(event);
   const analytics=await getCostAnalyzerAnalytics(options);
   await audit('REPORT','cost-analyzer-export','EXPORTED',{start:options.start,end:options.end,rows:analytics.trips?.length||0,role:u.role});
   return {statusCode:200,headers:{'Content-Type':'text/csv','Content-Disposition':`attachment; filename=cost-analyzer-${options.start}-to-${options.end}.csv`},body:toCostAnalyzerCsv(analytics.trips||[])};
  }
  if(p[0]==='admin'&&p[1]==='analytics'&&p[2]==='cost-report'&&method==='POST'){
   const u=await requireUser(bearer(event),['ADMIN']);
   const body=parseBody(event);
   const mergedQuery={queryStringParameters:{...(event.queryStringParameters||{}),...(body||{})}};
   const options=parseCostAnalyzerRange(mergedQuery);
   const analytics=await getCostAnalyzerAnalytics(options);
   const delivery=await sendCostAnalyzerReport(analytics,clean(u.display_name||u.email||'Admin'));
   await audit('REPORT','cost-analyzer-report','SENT',{start:options.start,end:options.end,emails:delivery.recipients?.length||0,role:u.role});
   return json(200,{analytics:{period:analytics.period,summary:analytics.summary,assumptions:analytics.assumptions},delivery});
  }
  if(p[0]==='admin'&&p[1]==='bookings'&&p[2]&&method==='PATCH'){
   const u=await requireUser(bearer(event),['ADMIN','DISPATCHER','DRIVER']);
   const b=parseBody(event),ref=decodeURIComponent(p[2]);
   const timingOverrideRequested=Object.prototype.hasOwnProperty.call(b,'timingOverride');
   if(timingOverrideRequested&&!['ADMIN','DISPATCHER'].includes(u.role))return json(403,{error:'Only Admin or Dispatch can override timing warnings.'});
   const timingOverrideReason=timingOverrideRequested?clean(b.timingOverride?.reason):'';
   if(timingOverrideRequested&&(b.timingOverride?.acknowledged!==true||timingOverrideReason.length<5||timingOverrideReason.length>500))return json(400,{error:'Confirm the timing override and enter a reason (5–500 characters).'});
   const before=await query('SELECT * FROM bookings WHERE reference=$1',[ref]);
   if(before.rows[0]?.duplicate_of)return json(409,{error:'This booking is a duplicate of '+before.rows[0].duplicate_of+'. Open that trip to make changes.'});
   if(!before.rows[0])return json(404,{error:'Booking not found'});
   const editingMock=String(before.rows[0].booking_source||'').toUpperCase()==='MOCK'||String(before.rows[0].status||'').toUpperCase()==='MOCK';
   if(editingMock&&u.role==='DRIVER')return json(409,{error:'Mock assignments are for review only; no live trip actions are available.'});
   if(editingMock&&u.role!=='DRIVER'){b.bookingSource='MOCK';b.status='MOCK';}

   // DRIVER role: only allowed to update trip status.
   if(u.role==='DRIVER'){
    const forbidden=['recalculateEstimate','fareInputs','driverName','vehicleUnit','estimatedFare','pickup','destination','pickupLocation','destinationLocation','pickup_location','dropoff_location','date','time','service','name','phone','email','submitterEntity','bookingSource','brokerCompanyName','brokerAcceptedRate','checkInTime','tripType','returnTripDate','returnTripTime','rateSet'];
    if(forbidden.some((key)=>Object.prototype.hasOwnProperty.call(b,key)))return json(403,{error:'Drivers may only update trip status'});
   }

   const hasTripSchedule=['tripType','returnTripDate','returnTripTime'].some(key=>Object.prototype.hasOwnProperty.call(b,key));
   const tripTypeValue=String(b.tripType??before.rows[0].trip_type??'ONE_WAY').toUpperCase();
   if(hasTripSchedule&&!['ONE_WAY','ROUND_TRIP','RECURRING'].includes(tripTypeValue))return json(400,{error:'Invalid trip type'});
   const returnDateValue=tripTypeValue==='ROUND_TRIP'?normalizeTripDate(b.returnTripDate??before.rows[0].return_trip_date??b.date??before.rows[0].trip_date):null;
   const returnTimeInput=Object.prototype.hasOwnProperty.call(b,'returnTripTime')?b.returnTripTime:before.rows[0].return_trip_time;
   const returnTimeValue=tripTypeValue==='ROUND_TRIP'?normalizeOptionalTripTime(returnTimeInput)||null:null;
   if(hasTripSchedule&&tripTypeValue==='ROUND_TRIP'&&!returnDateValue)return json(400,{error:'Return date is required'});
   if(hasTripSchedule&&tripTypeValue==='ROUND_TRIP'&&clean(returnTimeInput)&&!returnTimeValue)return json(400,{error:'Invalid return pickup time'});
   const hasCalculatedFare=b.recalculateEstimate===true||b.fareInputs!=null;
   let calculatedFare=null;
   if(hasCalculatedFare){
    const saved=mapBooking(before.rows[0]);
    try{
     let edited={...saved,vehicleUnit:b.vehicleUnit??saved.vehicleUnit,service:b.service??saved.service,pickup:b.pickup??saved.pickup,destination:b.destination??saved.destination,date:b.date??saved.date,time:b.time??saved.time,pickupTime:b.time??saved.pickupTime,appointmentTime:b.appointmentTime??saved.appointmentTime,...(b.fareInputs?{fareInputs:b.fareInputs,routeFareInputs:b.fareInputs.routeVerified?b.fareInputs:saved.routeFareInputs}:{}),...(hasTripSchedule?{tripScheduleExplicit:true,tripType:tripTypeValue,returnTripDate:returnDateValue,returnTripTime:returnTimeValue}:{})};
     if(Object.prototype.hasOwnProperty.call(b,'rateSet')){
      // 'gov' / 'standard' pin the trip to that rate set; anything else
      // ('auto', '', null) clears the pin so the engine re-derives the set
      // from the payer fields being saved with this update.
      const rateSetChoice=String(b.rateSet||'').toLowerCase();
      if(rateSetChoice==='gov'||rateSetChoice==='standard')edited.rateSet=rateSetChoice;
      else delete edited.rateSet;
      if(b.bookingSource!=null)edited.bookingSource=b.bookingSource;
      if(b.brokerCompanyName!=null)edited.brokerCompanyName=b.brokerCompanyName;
     }
     const settings=await readPlatformSettings();
     if(settings.fareRules?.smartTiming?.enabled)[edited]=await TripTiming.hydrate([edited],settings,query);
     if(b.fareInputs?.routeVerified)NexusRoute.validate(b.fareInputs,edited,settings.organization?.yardAddress);
     calculatedFare=b.recalculateEstimate===true?NexusFare.calculateEstimate(edited,settings):NexusFare.calculateBooking(edited,b.fareInputs,settings);
     if(b.recalculateEstimate===true)b.fareInputs=calculatedFare.inputs;
    }catch(error){return json(400,{error:error.message});}
   }
   const hasEstimatedFare=hasCalculatedFare||Object.prototype.hasOwnProperty.call(b,'estimatedFare');
   const estimatedFareRaw=hasCalculatedFare?calculatedFare.discountedTotal:hasEstimatedFare?Number(b.estimatedFare):null;
   if(hasEstimatedFare&&!Number.isFinite(estimatedFareRaw))return json(400,{error:'estimatedFare must be a valid number'});
   if(hasEstimatedFare&&estimatedFareRaw<0)return json(400,{error:'estimatedFare must be 0 or greater'});
   if(hasEstimatedFare&&!hasCalculatedFare&&u.role!=='ADMIN')return json(403,{error:'Only Admin can adjust fares'});

   const statusValue=b.status?String(b.status).toUpperCase().replaceAll('-','_'):null;
   const hasService=Object.prototype.hasOwnProperty.call(b,'service');
   const hasPickup=Object.prototype.hasOwnProperty.call(b,'pickup');
   const hasDestination=Object.prototype.hasOwnProperty.call(b,'destination');
  const hasPickupLocation=Object.prototype.hasOwnProperty.call(b,'pickupLocation')||Object.prototype.hasOwnProperty.call(b,'pickup_location');
  const hasDestinationLocation=Object.prototype.hasOwnProperty.call(b,'destinationLocation')||Object.prototype.hasOwnProperty.call(b,'dropoff_location');
   const hasDate=Object.prototype.hasOwnProperty.call(b,'date');
   const hasTime=Object.prototype.hasOwnProperty.call(b,'time');
  const hasDriverName=Object.prototype.hasOwnProperty.call(b,'driverName');
  if(hasDriverName&&clean(b.driverName)&&clean(b.driverName)!==clean(before.rows[0].driver_name)&&!editingMock&&!['COMPLETED','DELIVERED','CANCELLED','NO_SHOW','MISSED'].includes(String(before.rows[0].status).toUpperCase())){
   const driverDate=normalizeTripDate(b.date||before.rows[0].trip_date);
   const driverTime=normalizeOptionalTripTime(b.time||before.rows[0].pickup_time||before.rows[0].trip_time);
   if(!driverDate||!driverTime)return json(400,{error:'A valid pickup date and time are required to assign a driver.'});
   const weekday=new Date(`${driverDate}T12:00:00Z`).getUTCDay()||7;
   const coverage=await query(buildDriverAvailabilitySql()+` AND e.display_name=$4`,[weekday,driverTime,driverDate,clean(b.driverName)]);
   if(!Number(coverage.rows[0]?.driver_count))return json(409,{error:'This driver has no active schedule covering the pickup time. Adjust the driver schedule or choose another driver.'});
  }
  const hasVehicleUnit=Object.prototype.hasOwnProperty.call(b,'vehicleUnit');
  const timingChanged=(hasDate&&normalizeTripDate(b.date)!==normalizeTripDate(before.rows[0].trip_date))||(hasTime&&normalizeOptionalTripTime(b.time)!==normalizeOptionalTripTime(before.rows[0].pickup_time||before.rows[0].trip_time))||(b.service!=null&&resolveServicePolicyKey(b.service)!==resolveServicePolicyKey(before.rows[0].service))||(hasPickup&&clean(b.pickup)!==clean(before.rows[0].pickup))||(hasDestination&&clean(b.destination)!==clean(before.rows[0].destination))||(hasTripSchedule&&(tripTypeValue!==(before.rows[0].trip_type||'ONE_WAY')||(returnDateValue||'')!==(normalizeTripDate(before.rows[0].return_trip_date)||'')||(returnTimeValue||'')!==(normalizeOptionalTripTime(before.rows[0].return_trip_time)||'')));
  const driverChanged=hasDriverName&&clean(b.driverName)!==clean(before.rows[0].driver_name),vehicleChanged=hasVehicleUnit&&clean(b.vehicleUnit)!==clean(before.rows[0].vehicle_unit);
  if(!editingMock&&(driverChanged||vehicleChanged||timingChanged)&&!['COMPLETED','DELIVERED','CANCELLED','NO_SHOW','MISSED'].includes(String(before.rows[0].status).toUpperCase())){
   const proposed={...mapBooking(before.rows[0]),...b,reference:ref,pickupTime:b.time||b.pickupTime||mapBooking(before.rows[0]).pickupTime};
   const eligibleUnits=SERVICE_VEHICLE_PREFS[resolveServicePolicyKey(proposed.service)];
   if((vehicleChanged||timingChanged)&&clean(b.vehicleUnit)&&eligibleUnits&&!eligibleUnits.includes(clean(b.vehicleUnit)))return json(409,{code:'VEHICLE_SERVICE_MISMATCH',eligibleVehicleUnits:eligibleUnits,error:`${clean(b.vehicleUnit)} is not eligible for ${clean(proposed.service)} service. Choose ${eligibleUnits.join(' or ')}.`});
   const availability=await TimingAvailability.resources(proposed,await readPlatformSettings(),query,eligibleUnits,{allowPastPickup:!!timingOverrideReason});
   if(availability.reviewCode==='PICKUP_WINDOW_PASSED'&&(((driverChanged||timingChanged)&&clean(b.driverName))||((vehicleChanged||timingChanged)&&clean(b.vehicleUnit))))return json(409,{code:availability.reviewCode,error:availability.reviewReason});
   if(availability.plan&&!availability.plan.routingPending){
    if((driverChanged||timingChanged)&&clean(b.driverName)&&!availability.drivers.some(d=>d.display_name===clean(b.driverName)))return json(409,{error:'The driver is unavailable for the full trip, including preparation and handoff. Review schedules and overlapping trips.'});
    if((vehicleChanged||timingChanged)&&clean(b.vehicleUnit)&&!availability.vehicles.some(v=>v.unit_number===clean(b.vehicleUnit)))return json(409,{error:'This vehicle is unavailable for the full trip. Check fleet status and overlapping trips, or choose another vehicle.'});
   }
  }
  const hasNotes=Object.prototype.hasOwnProperty.call(b,'notes');
  const hasDispatchNote=Object.prototype.hasOwnProperty.call(b,'dispatchNote')||Object.prototype.hasOwnProperty.call(b,'note');
   const hasName=Object.prototype.hasOwnProperty.call(b,'name');
   const hasPhone=Object.prototype.hasOwnProperty.call(b,'phone');
   const hasEmail=Object.prototype.hasOwnProperty.call(b,'email');
  const hasAppointmentTime=Object.prototype.hasOwnProperty.call(b,'appointmentTime');
  const appointmentTimeValue=hasAppointmentTime?normalizeOptionalTripTime(b.appointmentTime):'';
  if(hasAppointmentTime&&!appointmentTimeValue)return json(400,{error:'appointmentTime must be a valid time (for example 2:00 PM).'});
  const hasPickupTime=Object.prototype.hasOwnProperty.call(b,'pickupTime')||Object.prototype.hasOwnProperty.call(b,'pickup_time');
  const pickupTimeInput=Object.prototype.hasOwnProperty.call(b,'pickupTime')?b.pickupTime:b.pickup_time;
  let pickupTimeValue=null;
  if(hasPickupTime){
   const raw=clean(pickupTimeInput);
   if(raw==='')pickupTimeValue=null;
   else{
    const normalized=normalizeOptionalTripTime(pickupTimeInput);
    if(!normalized)return json(400,{error:'pickupTime must be a valid time (for example 1:45 PM).'});
    pickupTimeValue=normalized;
   }
  }
  const proposedTripTime=hasTime?normalizeOptionalTripTime(b.time):'';
  const hasCheckInTime=Object.prototype.hasOwnProperty.call(b,'checkInTime');
  const checkInTimeValue=hasCheckInTime?normalizeOptionalTripTime(b.checkInTime):'';
  if(hasCheckInTime&&!checkInTimeValue)return json(400,{error:'checkInTime must be a valid time (for example 12:00 PM).'});
  const existingAppointmentTime=getSubmittedAppointmentTime(before.rows[0]);
  const effectiveAppointmentTime=appointmentTimeValue||(!existingAppointmentTime?proposedTripTime:'');
  if(!existingAppointmentTime&&!effectiveAppointmentTime&&!/Schedule basis:\s*PICKUP/i.test(clean(before.rows[0].notes)))return json(409,{error:'Appointment time must be entered by the submitter before further actions can proceed. Enter appointment time and save first.'});
  const hasBookingSource=Object.prototype.hasOwnProperty.call(b,'bookingSource')||Object.prototype.hasOwnProperty.call(b,'booking_source');
  const hasSubmitterEntity=Object.prototype.hasOwnProperty.call(b,'submitterEntity')||Object.prototype.hasOwnProperty.call(b,'submitter_entity');
  const hasBrokerCompanyName=Object.prototype.hasOwnProperty.call(b,'brokerCompanyName')||Object.prototype.hasOwnProperty.call(b,'broker_company_name');
  const hasBrokerAcceptedRate=Object.prototype.hasOwnProperty.call(b,'brokerAcceptedRate')||Object.prototype.hasOwnProperty.call(b,'broker_accepted_rate');
  const hasBrokerQuotedRate=Object.prototype.hasOwnProperty.call(b,'brokerQuotedRate')||Object.prototype.hasOwnProperty.call(b,'broker_quoted_rate');
  const bookingSourceInput=Object.prototype.hasOwnProperty.call(b,'bookingSource')?b.bookingSource:b.booking_source;
  const submitterEntityInput=Object.prototype.hasOwnProperty.call(b,'submitterEntity')?b.submitterEntity:b.submitter_entity;
  const brokerCompanyNameInput=Object.prototype.hasOwnProperty.call(b,'brokerCompanyName')?b.brokerCompanyName:b.broker_company_name;
  const brokerAcceptedRateInput=Object.prototype.hasOwnProperty.call(b,'brokerAcceptedRate')?b.brokerAcceptedRate:b.broker_accepted_rate;
  const brokerQuotedRateInput=Object.prototype.hasOwnProperty.call(b,'brokerQuotedRate')?b.brokerQuotedRate:b.broker_quoted_rate;
  const bookingSourceValue=hasBookingSource?normalizeBookingSource(bookingSourceInput):null;
  let brokerAcceptedRateValue=null;
  if(hasBrokerAcceptedRate){
   const raw=clean(brokerAcceptedRateInput);
   if(raw==='')brokerAcceptedRateValue=null;
   else{
    const parsed=Number(brokerAcceptedRateInput);
    if(!Number.isFinite(parsed)||parsed<0)return json(400,{error:'brokerAcceptedRate must be a valid number >= 0'});
    brokerAcceptedRateValue=parsed;
   }
  }
  let brokerQuotedRateValue=null;
  if(hasBrokerQuotedRate){
   const raw=clean(brokerQuotedRateInput);
   if(raw==='')brokerQuotedRateValue=null;
   else{
    const parsed=Number(brokerQuotedRateInput);
    if(!Number.isFinite(parsed)||parsed<0)return json(400,{error:'brokerQuotedRate must be a valid number >= 0'});
    brokerQuotedRateValue=parsed;
   }
  }

  const notesBase=hasNotes?clean(b.notes)||null:before.rows[0].notes;
  const notesWithAppointment=(hasAppointmentTime||(!existingAppointmentTime&&proposedTripTime))?upsertAppointmentNote(notesBase,effectiveAppointmentTime):notesBase;
  let notesValue=hasCheckInTime?upsertCheckInNote(notesWithAppointment,checkInTimeValue):notesWithAppointment;
  if(hasTripSchedule)notesValue=String(notesValue||'').replace(/\s*\|?\s*Round trip return:\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/g,'').trim();
  if(hasCalculatedFare)notesValue=String(notesValue||'').replace(/\s*\|?\s*Fare inputs: \{[^\n|]*\}/g,'').trim()+` | Fare inputs: ${JSON.stringify(b.fareInputs)}`;

   const r=await query(`
    UPDATE bookings
    SET status=COALESCE($2,status),
        driver_name=CASE WHEN $41 THEN $3 ELSE driver_name END,
        vehicle_unit=CASE WHEN $42 THEN $4 ELSE vehicle_unit END,
        estimated_fare=CASE WHEN $5 THEN $6 ELSE estimated_fare END,
        service=CASE WHEN $7 THEN $8 ELSE service END,
        pickup=CASE WHEN $9 THEN $10 ELSE pickup END,
      pickup_location=CASE WHEN $11 THEN $12 ELSE pickup_location END,
      destination=CASE WHEN $13 THEN $14 ELSE destination END,
      dropoff_location=CASE WHEN $15 THEN $16 ELSE dropoff_location END,
      trip_date=CASE WHEN $17 THEN $18 ELSE trip_date END,
      trip_time=CASE WHEN $19 THEN $20 ELSE trip_time END,
      notes=CASE WHEN $21 THEN $22 ELSE notes END,
      name=CASE WHEN $23 THEN $24 ELSE name END,
      phone=CASE WHEN $25 THEN $26 ELSE phone END,
      email=CASE WHEN $27 THEN $28 ELSE email END,
      booking_source=CASE WHEN $29 THEN $30 ELSE booking_source END,
      submitter_entity=CASE WHEN $31 THEN $32 ELSE submitter_entity END,
      broker_company_name=CASE WHEN $33 THEN $34 ELSE broker_company_name END,
      broker_accepted_rate=CASE WHEN $35 THEN $36 ELSE broker_accepted_rate END,
      trip_type=CASE WHEN $37 THEN $38 ELSE trip_type END,
      return_trip_date=CASE WHEN $37 THEN $39 ELSE return_trip_date END,
      return_trip_time=CASE WHEN $37 THEN $40 ELSE return_trip_time END,
        updated_at=now()
    WHERE reference=$1
    RETURNING *`,[
      ref,
      statusValue,
      clean(b.driverName)||null,
      clean(b.vehicleUnit)||null,
      hasEstimatedFare,
      hasEstimatedFare?estimatedFareRaw:null,
      hasService,
      hasService?clean(b.service)||before.rows[0].service:null,
      hasPickup,
      hasPickup?clean(b.pickup)||before.rows[0].pickup:null,
      hasPickupLocation,
      hasPickupLocation?clean(b.pickupLocation||b.pickup_location)||before.rows[0].pickup_location:null,
      hasDestination,
      hasDestination?clean(b.destination)||before.rows[0].destination:null,
      hasDestinationLocation,
      hasDestinationLocation?clean(b.destinationLocation||b.dropoff_location)||before.rows[0].dropoff_location:null,
      hasDate,
      hasDate?clean(b.date)||before.rows[0].trip_date:null,
      hasTime,
      hasTime?clean(b.time)||before.rows[0].trip_time:null,
      hasNotes||hasAppointmentTime||hasCheckInTime||hasCalculatedFare||hasTripSchedule,
      hasNotes||hasAppointmentTime||hasCheckInTime||hasCalculatedFare||hasTripSchedule?notesValue:null,
      hasName,
      hasName?clean(b.name)||before.rows[0].name:null,
      hasPhone,
      hasPhone?clean(b.phone)||before.rows[0].phone:null,
      hasEmail,
      hasEmail?clean(b.email)||before.rows[0].email:null,
      hasBookingSource,
      hasBookingSource?bookingSourceValue:null,
      hasSubmitterEntity,
      hasSubmitterEntity?clean(submitterEntityInput)||null:null,
      hasBrokerCompanyName,
      hasBrokerCompanyName?clean(brokerCompanyNameInput)||null:null,
      hasBrokerAcceptedRate,
      hasBrokerAcceptedRate?brokerAcceptedRateValue:null,
      hasTripSchedule,tripTypeValue,returnDateValue,returnTimeValue,
      hasDriverName,hasVehicleUnit
    ]);

  if(!r.rows[0])return json(404,{error:'Booking not found'});
  if(Object.prototype.hasOwnProperty.call(b,'rateSet')){
   await ensureBookingRateSetSchema();
   const rateSetChoice=String(b.rateSet||'').toLowerCase();
   const rateSetStored=(rateSetChoice==='gov'||rateSetChoice==='standard')?rateSetChoice:null;
   await query('UPDATE bookings SET rate_set=$2,updated_at=now() WHERE reference=$1',[ref,rateSetStored]);
   r.rows[0].rate_set=rateSetStored;
  }
  if(hasTripSchedule)await query(`UPDATE broker_requests SET parsed_payload=COALESCE(parsed_payload,'{}'::jsonb)||$2::jsonb,updated_at=now() WHERE booking_reference=$1`,[ref,JSON.stringify({trip_type:tripTypeValue,is_return_trip:tripTypeValue==='ROUND_TRIP',return_trip_date:returnDateValue,return_trip_time:returnTimeValue})]);
  if(calculatedFare?.inputs?.routeVerified){
    const inputs=calculatedFare.inputs;
    const routed=await query('UPDATE bookings SET route_fare_inputs=$2::jsonb,distance_miles=$3,estimated_duration=$4 WHERE reference=$1 RETURNING *',[ref,JSON.stringify(inputs),inputs.miles,Math.ceil(inputs.durationMinutes)+' min']);
    r.rows[0]=routed.rows[0];
  }

  if(hasPickupTime){
    await query('UPDATE bookings SET pickup_time=$2::time,updated_at=now() WHERE reference=$1',[ref,pickupTimeValue]).catch(()=>{});
    if(pickupTimeValue){
      await query(`UPDATE broker_requests SET
        parsed_payload=jsonb_set(COALESCE(parsed_payload,'{}'::jsonb),'{pickup_time}',to_jsonb($2::text),true),
        updated_at=now()
        WHERE id=(SELECT id FROM broker_requests WHERE booking_reference=$1 ORDER BY created_at DESC LIMIT 1)`,[ref,pickupTimeValue]).catch(()=>{});
    }else{
      await query(`UPDATE broker_requests SET
        parsed_payload=COALESCE(parsed_payload,'{}'::jsonb)-'pickup_time',
        updated_at=now()
        WHERE id=(SELECT id FROM broker_requests WHERE booking_reference=$1 ORDER BY created_at DESC LIMIT 1)`,[ref]).catch(()=>{});
    }
  }
  const afterRow=hasPickupTime?(await query('SELECT * FROM bookings WHERE reference=$1 LIMIT 1',[ref])).rows?.[0]||r.rows[0]:r.rows[0];
  if(timingOverrideReason){
   await query('INSERT INTO trip_status_history(booking_reference,status,status_label,note,actor) VALUES($1,$2,$3,$4,$5)',[ref,afterRow.status,statusLabel(afterRow.status),`Timing override: ${timingOverrideReason}`,u.display_name||u.email||u.role]);
   await audit('BOOKING',ref,'TIMING_OVERRIDE',{reason:timingOverrideReason,by:u.id||u.email,role:u.role,date:afterRow.trip_date,pickupTime:afterRow.pickup_time||afterRow.trip_time,appointmentTime:b.appointmentTime||getSubmittedAppointmentTime(afterRow)});
  }
  await TripTiming.persist({...mapBooking(afterRow),fareInputs:b.fareInputs},await readPlatformSettings(),query);

  if(hasBrokerQuotedRate){
   await query(`UPDATE broker_requests SET broker_quoted_rate=$2,updated_at=now() WHERE id=(SELECT id FROM broker_requests WHERE booking_reference=$1 ORDER BY created_at DESC LIMIT 1)`,[ref,brokerQuotedRateValue]).catch(()=>{});
    await query('UPDATE bookings SET broker_quoted_rate=$2,updated_at=now() WHERE reference=$1',[ref,brokerQuotedRateValue]).catch(()=>{});
  }

  const shouldResetReminders=!editingMock&&(hasDate||hasTime||hasPickupTime||hasPickup||hasDestination||hasDriverName||hasVehicleUnit);
   if(shouldResetReminders){
    await query(`
      UPDATE bookings
      SET reminder_sent=false,
          notification_status=(COALESCE(notification_status,'{}')::jsonb - 'driverReminder2h'),
          updated_at=now()
      WHERE reference=$1
    `,[ref]).catch(()=>{});
   }

  const noteValue=clean((hasDispatchNote?(b.dispatchNote||b.note):b.note) || '')||null;
  const fieldHistoryEntries=collectBookingFieldHistoryEntries(before.rows[0],afterRow);
  if(fieldHistoryEntries.length){
   for(const historyNote of fieldHistoryEntries){
    await query('INSERT INTO trip_status_history(booking_reference,status,status_label,note,actor) VALUES($1,$2,$3,$4,$5)',[ref,afterRow.status,statusLabel(afterRow.status),historyNote,u.display_name]);
   }
   const summary=`Updated fields: ${fieldHistoryEntries.map((entry)=>entry.split(' changed:')[0]).join(', ')}`;
   await query('INSERT INTO trip_status_history(booking_reference,status,status_label,note,actor) VALUES($1,$2,$3,$4,$5)',[ref,afterRow.status,statusLabel(afterRow.status),summary,u.display_name]);
  }
  if(noteValue){
   await query('INSERT INTO trip_status_history(booking_reference,status,status_label,note,actor) VALUES($1,$2,$3,$4,$5)',[ref,afterRow.status,statusLabel(afterRow.status),`Dispatch note: ${noteValue}`,u.display_name]);
  }
   await audit('BOOKING',ref,'UPDATED',{
    status:afterRow.status,
    estimatedFare:hasEstimatedFare?estimatedFareRaw:undefined,
    pickup:hasPickup?clean(b.pickup):undefined,
    destination:hasDestination?clean(b.destination):undefined,
    date:hasDate?clean(b.date):undefined,
    time:hasTime?clean(b.time):undefined,
    pickupTime:hasPickupTime?pickupTimeValue:undefined,
    driverName:b.driverName||undefined,
    vehicleUnit:b.vehicleUnit||undefined,
    bookingSource:hasBookingSource?bookingSourceValue:undefined,
    appointmentTime:(hasAppointmentTime||(!existingAppointmentTime&&proposedTripTime))?effectiveAppointmentTime:undefined,
    checkInTime:hasCheckInTime?checkInTimeValue:undefined,
    submitterEntity:hasSubmitterEntity?clean(submitterEntityInput):undefined,
    brokerCompanyName:hasBrokerCompanyName?clean(brokerCompanyNameInput):undefined,
    brokerAcceptedRate:hasBrokerAcceptedRate?brokerAcceptedRateValue:undefined,
    by:u.role
   });

  const notifications=editingMock?{status:'skipped',reason:'MOCK TRIP'}:await sendTripStakeholderUpdate(before.rows[0],afterRow,u,noteValue||'').catch(()=>({status:'failed'}));
  const calendarSync=editingMock?{status:'skipped',reason:'MOCK TRIP'}:await syncCalendarLifecycle(afterRow);
  return json(200,{booking:withCurrentEstimate(mapBooking(afterRow),await readPlatformSettings()),notifications,calendarSync});
  }
  if(p[0]==='admin'&&p[1]==='bookings'&&p[2]&&p[3]==='advance'&&method==='POST'){
   const u=await requireUser(bearer(event),['ADMIN','DISPATCHER']);const ref=decodeURIComponent(p[2]);const current=await query('SELECT * FROM bookings WHERE reference=$1',[ref]);if(!current.rows[0])return json(404,{error:'Booking not found'});const currentStatus=String(current.rows[0].status||'').toUpperCase();const next=STATUS_FLOW[currentStatus]||currentStatus;
    const submittedAppointment=getSubmittedAppointmentTime(current.rows[0]);
    if(!submittedAppointment&&!/Schedule basis:\s*PICKUP/i.test(clean(current.rows[0].notes)))return json(409,{error:'Appointment time is required before advancing this trip. The submitter must provide appointment time first.',booking:mapBooking(current.rows[0])});
   if(!next||next===currentStatus)return json(409,{error:'Trip is already at the furthest workflow step for manual advance.',booking:mapBooking(current.rows[0])});
  const driverAvailabilitySql=buildDriverAvailabilitySql();
   const bookingDate=clean(current.rows[0].trip_date)||new Date().toISOString().slice(0,10);
   const bookingTimeRaw=clean(current.rows[0].trip_time||current.rows[0].time||'08:00');
   const bookingTime=/^\d{2}:\d{2}/.test(bookingTimeRaw)?bookingTimeRaw.slice(0,5):'08:00';
   const bookingWeekday=new Date(`${bookingDate}T12:00:00`).getDay()||7;
  const availabilityCheck=await query(driverAvailabilitySql,[bookingWeekday,bookingTime,bookingDate]);
   const vehicleCheck=await query(`SELECT COUNT(*) as vehicle_count FROM vehicles WHERE active=true AND status='AVAILABLE'`,[]);
   const driversAvailable=Number(availabilityCheck.rows[0]?.driver_count ?? availabilityCheck.rows[0]?.available ?? 0);
   const vehiclesAvailable=Number(vehicleCheck.rows[0]?.vehicle_count||0);
   const availability={available:driversAvailable>0&&vehiclesAvailable>0,drivers:{available:driversAvailable},vehicles:{available:vehiclesAvailable}};
   const approval=canAdvanceBookingForAvailability({currentStatus:current.rows[0].status,nextStatus:next,availability});
   if(!approval.allowed){return json(409,{error:approval.message,approval,booking:mapBooking(current.rows[0])});}
  const r=await query('UPDATE bookings SET status=$2,updated_at=now() WHERE reference=$1 RETURNING *',[ref,next]);await query('INSERT INTO trip_status_history(booking_reference,status,status_label,actor) VALUES($1,$2,$3,$4)',[ref,next,statusLabel(next),u.display_name||u.email||u.role]);await audit('BOOKING',ref,'STATUS_ADVANCED',{from:current.rows[0].status,to:next});
  const calendarSync=await syncCalendarLifecycle(r.rows[0]);
  if(next==='COMPLETED')await issueFacilityCompletionInvoice(r.rows[0]).catch(err=>console.error('[FACILITY_INVOICE]',err.message));
  const advanceNote=`Status advanced from ${statusLabel(current.rows[0].status)} to ${statusLabel(next)} by ${u.display_name||u.email||u.role}.`;
  const advanceNotifications=await sendTripStakeholderUpdate(current.rows[0],r.rows[0],u,advanceNote).catch(()=>({status:'failed'}));
   // When driver is en route and customer only paid a deposit, send the balance-due reminder
   if(next==='EN_ROUTE'&&current.rows[0].payment_status==='DEPOSIT_PAID'&&!current.rows[0].balance_reminder_sent_at){
    const bk=mapBooking(r.rows[0]);
    await sendBalanceDueReminder(bk,current.rows[0].balance_due).catch(e=>console.error('[BALANCE_REMINDER]',e.message));
    await query('UPDATE bookings SET payment_status=$2,balance_reminder_sent_at=now(),updated_at=now() WHERE reference=$1',[ref,'BALANCE_REMINDER_SENT']);
   }
  return json(200,{booking:mapBooking(r.rows[0]),approval,notifications:advanceNotifications,calendarSync});
  }
  if(p[0]==='fleet'&&p[1]==='live'&&method==='GET'){
    let u=null;try{if(bearer(event))u=await requireUser(bearer(event))}catch{}
    const includeAll=String(event.queryStringParameters?.includeAll||'').toLowerCase()==='true';
    const whereClause=includeAll?'':' WHERE last_seen_at IS NULL OR last_seen_at>now()-interval \'24 hours\'';
    const sqlVariants=[
     `SELECT unit_number,vehicle_type,status,latitude,longitude,heading,speed_mph,last_seen_at,driver_scope_id,active,metadata FROM vehicles${whereClause} ORDER BY unit_number`,
     `SELECT unit_number,vehicle_type,status,latitude,longitude,heading,speed_mph,last_seen_at,driver_scope_id,active FROM vehicles${whereClause} ORDER BY unit_number`,
     `SELECT unit_number,vehicle_type,status,latitude,longitude,heading,speed_mph,last_seen_at,driver_scope_id FROM vehicles${whereClause} ORDER BY unit_number`,
      `SELECT unit_number,vehicle_type,status,latitude,longitude,last_seen_at FROM vehicles${whereClause} ORDER BY unit_number`,
      `SELECT unit_number,vehicle_type,status,lat AS latitude,lng AS longitude,heading,speed_mph,last_seen_at,driver_scope_id,active,metadata FROM vehicles${whereClause} ORDER BY unit_number`,
      `SELECT unit_number,vehicle_type,status,lat AS latitude,lng AS longitude,heading,speed_mph,last_seen_at,driver_scope_id,active FROM vehicles${whereClause} ORDER BY unit_number`,
      `SELECT unit_number,vehicle_type,status,lat AS latitude,lng AS longitude,last_seen_at FROM vehicles${whereClause} ORDER BY unit_number`,
      `SELECT unit_number,vehicle_type,status,lat AS latitude,lng AS longitude,last_seen AS last_seen_at FROM vehicles ORDER BY unit_number`,
      `SELECT unit_number,vehicle_type,status FROM vehicles ORDER BY unit_number`
    ];
    let r=null;
    for(const sql of sqlVariants){
     try{r=await query(sql);break;}catch{}
    }
    if(!r) throw Object.assign(new Error('Fleet records unavailable for current schema'),{statusCode:500});
    return json(200,{generatedAt:new Date().toISOString(),role:u?.role||'PUBLIC',includeAll,vehicles:r.rows.map(v=>({id:v.unit_number,unit:v.unit_number,type:v.vehicle_type,status:v.status,lat:Number(v.latitude),lng:Number(v.longitude),heading:Number(v.heading||0),speed:Number(v.speed_mph||0),lastSeen:v.last_seen_at,driverScopeId:v.driver_scope_id||null,active:v.active!==false,eligibleServices:Object.keys(SERVICE_VEHICLE_PREFS).filter(service=>SERVICE_VEHICLE_PREFS[service].includes(v.unit_number)),metadata:v.metadata||{}}))});
  }
  // Auto-assign: find best available driver + vehicle for a booking
  if(p[0]==='dispatch'&&p[1]==='auto-assign'&&method==='POST'){
   await requireUser(bearer(event),['DISPATCHER','ADMIN']);
   const b=parseBody(event);
   const ref=clean(b.bookingReference);
   if(!ref)return json(400,{error:'bookingReference required'});
   const booking=await query('SELECT * FROM bookings WHERE reference=$1',[ref]);
   if(!booking.rows[0])return json(404,{error:'Booking not found'});
   const result=await autoAssign(booking.rows[0]);
   return json(result.assigned?200:409,result);
  }
  if(p[0]==='dispatch'&&p[1]==='drivers'&&method==='GET'){
   let user=null;try{if(bearer(event))user=await requireUser(bearer(event),['DISPATCHER','ADMIN']);}catch{};
     const now=new Date();
     const currentClock=operatingClock(now);
     const todayIso=currentClock.date;
     const nowTime=currentClock.time;
     const includeAll=String(event.queryStringParameters?.includeAll||'').toLowerCase()==='true';
     const requestedDateRaw=clean(event.queryStringParameters?.date||todayIso);
     const requestedTimeRaw=clean(event.queryStringParameters?.time||nowTime);
     const requestedDate=/^\d{4}-\d{2}-\d{2}$/.test(requestedDateRaw)?requestedDateRaw:todayIso;
     const requestedTime=/^\d{2}:\d{2}/.test(requestedTimeRaw)?requestedTimeRaw.slice(0,5):nowTime;
     const weekday=new Date(`${requestedDate}T12:00:00`).getDay()||7; // ISO weekday: Mon=1 … Sun=7
     const driverScopeSql=buildDriverScopeSql();
     const driverRows=await query(`
      SELECT e.id, e.display_name AS name, e.email, e.phone,
        (e.active AND COALESCE(u.active,false) AND (u.role='DRIVER' OR EXISTS (SELECT 1 FROM user_role_requests rr WHERE rr.user_id=u.id AND rr.role='DRIVER' AND rr.status='APPROVED'))) AS active,
        u.user_code, u.id AS user_id,
        ${driverScopeSql} AS scope_id,
        v.unit_number AS vehicle_unit, v.vehicle_type, v.status AS vehicle_status
      FROM employees e
      LEFT JOIN users u ON e.user_id=u.id
      LEFT JOIN vehicles v ON v.driver_scope_id=(${driverScopeSql})
      WHERE e.role='DRIVER'
      ORDER BY e.active DESC, e.display_name
     `);
     const activeShiftRows=await query(`
      SELECT employee_id, weekday_iso, start_time::text AS start_time, end_time::text AS end_time,
        effective_start_date, effective_end_date
      FROM employee_shifts
      WHERE assignment_role='DRIVER' AND active=true
        AND weekday_iso=$1
        AND start_time::time<=$2::time AND end_time::time>$2::time
        AND effective_start_date<=$3::date
        AND (effective_end_date IS NULL OR effective_end_date>=$3::date)
     `,[weekday,requestedTime,requestedDate]);
     const scheduleRows=await query(`
      SELECT employee_id, weekday_iso, start_time::text AS start_time, end_time::text AS end_time,
        effective_start_date, effective_end_date, active
      FROM employee_shifts
      WHERE assignment_role='DRIVER' AND active=true
        AND effective_start_date<=$1::date + interval '31 day'
        AND (effective_end_date IS NULL OR effective_end_date>=$1::date)
      ORDER BY weekday_iso, start_time
     `,[requestedDate]);
     // Trip counts for requested day
   const tripCounts=await query(`
    SELECT driver_user_id,driver_name, COUNT(*) as total,
           COUNT(*) FILTER (WHERE upper(replace(status,'-','_')) IN ('EN_ROUTE','ARRIVED','ARRIVED_PICKUP','IN_TRANSIT','PATIENT_ON_BOARD','DEPARTED')) as active
    FROM bookings
    WHERE trip_date=$1 AND driver_name IS NOT NULL
    GROUP BY driver_user_id,driver_name
     `,[requestedDate]);
   const countMap={};for(const r of tripCounts.rows){const key=r.driver_user_id||r.driver_name;const counts=countMap[key]||{total:0,active:0};counts.total+=Number(r.total);counts.active+=Number(r.active);countMap[key]=counts;}
     const onShiftMap=new Map((activeShiftRows.rows||[]).map((row)=>[String(row.employee_id),row]));
     const scheduleMap=new Map();
     for(const row of scheduleRows.rows||[]){
      const key=String(row.employee_id);
      if(!scheduleMap.has(key)) scheduleMap.set(key,[]);
      scheduleMap.get(key).push({
        weekdayIso:Number(row.weekday_iso),
        startTime:String(row.start_time||'').slice(0,5),
        endTime:String(row.end_time||'').slice(0,5),
        effectiveStartDate:row.effective_start_date,
        effectiveEndDate:row.effective_end_date,
        active:row.active!==false
      });
     }
     const allDrivers=(driverRows.rows||[]).map((d)=>{
      const key=String(d.id);
      const shift=onShiftMap.get(key)||null;
      const tripsTotal=countMap[d.user_id]?.total||countMap[d.name]?.total||0;
      const activeTrips=countMap[d.user_id]?.active||countMap[d.name]?.active||0;
      const onDuty=d.active===true&&Boolean(shift);
      const status=activeTrips>0?'ON_TRIP':(onDuty?'ON_DUTY':'OFF_DUTY');
      return {
        id:d.id,
        userId:d.user_id,
        userCode:d.user_code,
        name:d.name,
        email:d.email||null,
        phone:d.phone||null,
        scopeId:d.scope_id,
        active:d.active===true,
        shiftStart:shift?String(shift.start_time||'').slice(0,5):null,
        shiftEnd:shift?String(shift.end_time||'').slice(0,5):null,
        vehicleUnit:d.vehicle_unit||null,
        vehicleType:d.vehicle_type||null,
        vehicleStatus:d.vehicle_status||null,
        tripsOnDate:tripsTotal,
        activeTrips,
        onDuty,
        status,
        schedule:scheduleMap.get(key)||[]
      };
     });
     const drivers=includeAll?allDrivers:allDrivers.filter((d)=>d.onDuty||d.activeTrips>0);
     const onDutyCount=allDrivers.filter((d)=>d.onDuty).length;
     const onTripCount=allDrivers.filter((d)=>d.activeTrips>0).length;
     const offDutyCount=allDrivers.filter((d)=>!d.onDuty).length;
     return json(200,{generatedAt:now.toISOString(),targetDate:requestedDate,targetTime:requestedTime,includeAll,onDuty:onDutyCount,onTrip:onTripCount,offDuty:offDutyCount,totalDrivers:allDrivers.length,drivers});
  }
  // Admin: reset all test credentials (idempotent upsert for all standard roles)
  if(p[0]==='admin'&&p[1]==='reset-credentials'&&method==='POST'){
   await requireUser(bearer(event),['ADMIN']);
   const orgRow=await query("SELECT organization_id FROM users WHERE role='ADMIN' LIMIT 1");
   const orgId=orgRow.rows[0]?.organization_id||null;
   const result=await ensureDefaultTestUsers(query,{organizationId:orgId});
   await audit('USER','system','CREDENTIALS_RESET',{count:result.results.length});
   return json(200,{ok:true,results:result.results,created:result.created,updated:result.updated,message:`${result.results.length} accounts reset. All credentials restored.`});
  }
  // Admin: list users
  if(p[0]==='admin'&&p[1]==='role-requests'&&method==='GET'){
   await ensureMultiRoleSchema();
   await requireUser(bearer(event),['ADMIN']);
   const result=await query(`SELECT rr.id,rr.role,rr.status,rr.requested_at,rr.reviewed_at,rr.scope_id,u.id AS user_id,u.email,u.display_name,u.phone
     FROM user_role_requests rr JOIN users u ON u.id=rr.user_id
     WHERE rr.role<>'PATIENT' ORDER BY CASE rr.status WHEN 'PENDING' THEN 0 ELSE 1 END,rr.requested_at DESC LIMIT 250`);
   return json(200,{requests:result.rows.map(row=>({id:row.id,userId:row.user_id,email:row.email,name:row.display_name,phone:row.phone,role:row.role,status:row.status,scopeId:row.scope_id,requestedAt:row.requested_at,reviewedAt:row.reviewed_at}))});
  }
  if(p[0]==='admin'&&p[1]==='role-requests'&&p[2]&&method==='POST'){
   await ensureMultiRoleSchema();
   const me=await requireUser(bearer(event),['ADMIN']),requestId=decodeURIComponent(p[2]),b=parseBody(event),decision=String(b.decision||'').toUpperCase();
   if(!['APPROVED','REJECTED'].includes(decision))return json(400,{error:'Decision must be APPROVED or REJECTED'});
   const client=await getPool().connect();let request,scopeId,updated,additionalCodes=null;
   try{
    await client.query('BEGIN');const q=client.query.bind(client);
    request=(await q(`SELECT rr.*,u.email FROM user_role_requests rr JOIN users u ON u.id=rr.user_id WHERE rr.id=$1 LIMIT 1 FOR UPDATE OF rr`,[requestId])).rows[0];
    if(!request)throw Object.assign(Error('Role request not found'),{statusCode:404});
    scopeId=clean(b.scopeId)||request.scope_id||null;
    if(decision==='APPROVED'&&request.role==='DRIVER'&&!scopeId)throw Object.assign(Error('Driver approval requires a driver scope ID'),{statusCode:400});
    if(decision==='APPROVED'&&request.role==='FACILITY')await requireActiveFacility(q,scopeId);
    // Optional additional facilities, applied only when the approve payload
    // carries them: each must be an active facility, like the primary.
    if(decision==='APPROVED'&&request.role==='FACILITY'&&b.additionalFacilityCodes!==undefined){
     if(!Array.isArray(b.additionalFacilityCodes)||b.additionalFacilityCodes.some(c=>typeof c!=='string'))throw Object.assign(Error('Choose valid additional facilities.'),{statusCode:400});
     additionalCodes=[...new Set(b.additionalFacilityCodes.map(clean).filter(Boolean))].filter(code=>code!==scopeId);
     for(const code of additionalCodes)await requireActiveFacility(q,code);
    }
    updated=await q(`UPDATE user_role_requests SET status=$2,scope_id=$3,reviewed_at=now(),reviewed_by=$4,notes=$5 WHERE id=$1 RETURNING *`,[requestId,decision,scopeId,me.id,clean(b.notes)||null]);
    if(decision==='APPROVED'&&request.role==='FACILITY')await q("UPDATE users SET scope_id=$2,updated_at=now() WHERE id=$1 AND role='FACILITY'",[request.user_id,scopeId]);
    if(decision==='APPROVED'&&request.role==='FACILITY'){
     if(additionalCodes){
      const keep=[scopeId,...additionalCodes];
      await q('DELETE FROM user_facilities WHERE user_id=$1 AND NOT (facility_code=ANY($2::text[]))',[request.user_id,keep]);
      for(const code of keep)await q('INSERT INTO user_facilities(user_id,facility_code) VALUES($1,$2) ON CONFLICT DO NOTHING',[request.user_id,code]);
     }else await q('INSERT INTO user_facilities(user_id,facility_code) VALUES($1,$2) ON CONFLICT DO NOTHING',[request.user_id,scopeId]);
    }
    await client.query('COMMIT');
   }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
   await audit('USER_ROLE',requestId,decision,{userId:request.user_id,email:request.email,role:request.role,scopeId,...(additionalCodes?{facilityCodes:[scopeId,...additionalCodes]}:{}),by:me.email});
   return json(200,{request:updated.rows[0]});
  }
  // Admin: emergency password reset by email (manual support fallback)
  if(p[0]==='admin'&&p[1]==='users'&&p[2]==='reset-password'&&method==='POST'){
   const me=await requireUser(bearer(event),['ADMIN']);
   await ensurePasswordResetColumns();
   const b=parseBody(event);
   const targetEmail=clean(b.email).toLowerCase();
   if(targetEmail===DemoAccount.EMAIL)return json(400,{error:'Use User Management → Manage → Issue demo password for this presentation account.'});
   if(!targetEmail)return json(400,{error:'email is required'});
   const userRes=await query('SELECT id,email,display_name,role,active FROM users WHERE lower(email)=lower($1) LIMIT 1',[targetEmail]);
   const target=userRes.rows[0];
   if(!target)return json(404,{error:'User not found'});
   if(target.active===false)return json(409,{error:'Cannot reset password for inactive user'});

   const tempPassword=generateTempPassword(14);
   const passwordHash=hashPassword(tempPassword);
   const tempPasswordExpiresAt=new Date(Date.now()+2*60*60*1000).toISOString();

   await query(
    'UPDATE users SET password_hash=$2,must_change_password=true,password_reset_expires=$3,password_reset_token=null,password_reset_used=false,updated_at=now() WHERE id=$1',
    [target.id,passwordHash,tempPasswordExpiresAt]
   );

   let emailDeliveryStatus='skipped';
   let warning='';
   try{
    const appBase=(process.env.APP_BASE_URL||process.env.SITE_URL||process.env.URL||'https://nexusmt.com').replace(/\/$/,'');
    const isDriver=String(target.role||'').toUpperCase()==='DRIVER';
    const loginUrl=isDriver?`${appBase}/driver-app.html`:`${appBase}/livecare.html`;
    const expiresLabel=new Date(tempPasswordExpiresAt).toLocaleString('en-US',{timeZone:'America/New_York'});
    const html=`
      <h2>Nexus temporary password issued</h2>
      <p>A temporary password was created for <strong>${clean(target.email)}</strong>.</p>
      <p><strong>Temporary password:</strong> <code style="font-size:16px">${tempPassword}</code></p>
      <p>This temporary password expires in <strong>2 hours</strong> (${expiresLabel} ET).</p>
      <p>Sign in at <a href="${loginUrl}">${loginUrl}</a> and change your password immediately.</p>
    `;
    const emailResult=await sendEmail([clean(target.email).toLowerCase()],'Your Nexus temporary password',html);
    emailDeliveryStatus=emailResult?.status||'skipped';
    if(emailDeliveryStatus!=='sent')warning='Password reset completed, but credential email was not delivered automatically. Share the temporary password with the user securely.';
   }catch(err){
    emailDeliveryStatus='failed';
    warning='Password reset completed, but credential email failed to send. Share the temporary password with the user securely.';
   }

   await audit('USER',String(target.id),'ADMIN_PASSWORD_RESET',{by:me.email,targetEmail:target.email,role:target.role,expiresAt:tempPasswordExpiresAt,emailDeliveryStatus});
   return json(200,{
    ok:true,
    user:{id:String(target.id),email:target.email,name:target.display_name,role:target.role,mustChangePassword:true},
    tempPassword,
    tempPasswordExpiresAt,
    emailDeliveryStatus,
    warning,
    message:'Temporary password issued. User must change password at next login.'
   });
  }
  // Admin: set a specific password by email (support use only)
  if(p[0]==='admin'&&p[1]==='users'&&p[2]==='set-password'&&method==='POST'){
   const me=await requireUser(bearer(event),['ADMIN']);
   await ensurePasswordResetColumns();
   const b=parseBody(event);
   const targetEmail=clean(b.email).toLowerCase();
   const newPassword=String(b.password||'');
   if(targetEmail===DemoAccount.EMAIL)return json(400,{error:'Use User Management → Manage → Issue demo password for this presentation account.'});
   const sendCredentialEmail=Boolean(b.sendEmail);
   if(!targetEmail)return json(400,{error:'email is required'});
   if(newPassword.length<8)return json(400,{error:'password must be at least 8 characters'});
   const userRes=await query('SELECT id,email,display_name,role,active FROM users WHERE lower(email)=lower($1) LIMIT 1',[targetEmail]);
   const target=userRes.rows[0];
   if(!target)return json(404,{error:'User not found'});
   if(target.active===false)return json(409,{error:'Cannot set password for inactive user'});

   const passwordHash=hashPassword(newPassword);
   await query(
    'UPDATE users SET password_hash=$2,must_change_password=true,password_reset_expires=$3,password_reset_token=null,password_reset_used=false,updated_at=now() WHERE id=$1',
    [target.id,passwordHash,new Date(Date.now()+2*60*60*1000).toISOString()]
   );

   let emailDeliveryStatus='skipped';
   let warning='';
   if(sendCredentialEmail){
    try{
      const appBase=(process.env.APP_BASE_URL||process.env.SITE_URL||process.env.URL||'https://nexusmt.com').replace(/\/$/,'');
      const isDriver=String(target.role||'').toUpperCase()==='DRIVER';
      const loginUrl=isDriver?`${appBase}/driver-app.html`:`${appBase}/livecare.html`;
      const html=`
        <h2>Nexus password updated</h2>
        <p>Your account password has been updated for <strong>${clean(target.email)}</strong>.</p>
        <p><strong>Temporary password:</strong> <code style="font-size:16px">${newPassword}</code></p>
        <p>Sign in at <a href="${loginUrl}">${loginUrl}</a> and change your password immediately.</p>
      `;
      const emailResult=await sendEmail([clean(target.email).toLowerCase()],'Your Nexus password has been updated',html);
      emailDeliveryStatus=emailResult?.status||'skipped';
      if(emailDeliveryStatus!=='sent')warning='Password updated, but email was not delivered automatically.';
    }catch(_err){
      emailDeliveryStatus='failed';
      warning='Password updated, but email delivery failed.';
    }
   }

   await audit('USER',String(target.id),'ADMIN_SET_PASSWORD',{by:me.email,targetEmail:target.email,role:target.role,emailDeliveryStatus});
   return json(200,{ok:true,user:{id:String(target.id),email:target.email,name:target.display_name,role:target.role,mustChangePassword:true},emailDeliveryStatus,warning,message:'Password set successfully. User must change password at next login.'});
  }
  // Admin: create user
  if(p[0]==='admin'&&p[1]==='users'&&!p[2]&&method==='POST'){
    try{
    const me=await requireUser(bearer(event),['ADMIN']);
    await query('ALTER TABLE users ADD COLUMN IF NOT EXISTS phone text').catch(()=>{});
    await query('ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password boolean DEFAULT false').catch(()=>{});
    await query('ALTER TABLE users ADD COLUMN IF NOT EXISTS password_reset_expires timestamptz').catch(()=>{});
    const b=parseBody(event);required(b,['email','phone','name','role']);
   const validRoles=['STAFF','ADMIN','DISPATCHER','FACILITY','DRIVER','BILLING','QA','EXECUTIVE','PATIENT','CARETAKER',...EMS_ROLES];
   if(!validRoles.includes(String(b.role).toUpperCase()))return json(400,{error:'Invalid role'});
   const assignedFacility=String(b.role).toUpperCase()==='FACILITY'?await requireActiveFacility(query,b.scopeId):null;
   // Optional additional facilities for a facility manager: each must name
   // an active facility, validated exactly like the primary. Absent field
   // means primary only.
   const additionalFacilities=[];
   if(assignedFacility&&b.additionalFacilityCodes!==undefined){
    if(!Array.isArray(b.additionalFacilityCodes)||b.additionalFacilityCodes.some(c=>typeof c!=='string'))return json(400,{error:'Choose valid additional facilities.'});
    for(const code of [...new Set(b.additionalFacilityCodes.map(clean).filter(Boolean))])if(code!==assignedFacility.facility_code)additionalFacilities.push(await requireActiveFacility(query,code));
   }
   const orderedAdditionals=[...additionalFacilities].sort((x,y)=>x.name.localeCompare(y.name));
   const assignedCodes=assignedFacility?[assignedFacility.facility_code,...orderedAdditionals.map(f=>f.facility_code)]:[];
   const assignedNames=assignedFacility?[assignedFacility.name,...orderedAdditionals.map(f=>f.name)]:[];
   const phoneDigits=normalizeE164(b.phone);
   if(!phoneDigits)return json(400,{error:'Enter a valid international phone number with country code, such as +1 240 555 0101'});
   const existing=await query('SELECT id FROM users WHERE lower(email)=lower($1)',[b.email]);
   if(existing.rows[0])return json(409,{error:'A user with that email already exists'});
    const tempPassword=generateTempPassword(14);
    const passwordHash=hashPassword(tempPassword);
    const tempPasswordExpiresAt=new Date(Date.now()+2*60*60*1000).toISOString();
   const userId=crypto.randomUUID();
  // Resolve organization_id for the new user. Some environments enforce NOT NULL.
  let orgId=null;
  const meId=String(me?.id||'').trim();
  const meEmail=clean(me?.email).toLowerCase();
  const isUuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(meId);
  if(isUuid){
   const adminRow=await query('SELECT organization_id FROM users WHERE id=$1',[meId]).catch(()=>({rows:[]}));
   orgId=adminRow.rows[0]?.organization_id||null;
  }
  if(!orgId&&meEmail){
   const adminByEmail=await query('SELECT organization_id FROM users WHERE lower(email)=lower($1) LIMIT 1',[meEmail]).catch(()=>({rows:[]}));
   orgId=adminByEmail.rows[0]?.organization_id||null;
  }
  if(!orgId){
   const orgRow=await query('SELECT id FROM organizations ORDER BY created_at ASC LIMIT 1').catch(()=>({rows:[]}));
   orgId=orgRow.rows[0]?.id||null;
  }
  if(!orgId){
   return json(500,{error:'Organization setup is incomplete. Run reset standard accounts, then try creating the user again.'});
  }
   let policyEnforced=true;
   let warning='';
   const normalizedEmail=clean(b.email).toLowerCase();
   const normalizedName=clean(b.name);
   const accessTitle=EMS_ACCESS[String(b.role).toUpperCase()]?String(b.role).toUpperCase():null;
   const normalizedRole=EMS_ACCESS[accessTitle]?.role||String(b.role).toUpperCase();
   const identitySubject=crypto.randomUUID();
   try{
    await query(`INSERT INTO users(id,email,display_name,role,password_hash,phone,must_change_password,password_reset_expires,active,organization_id,identity_subject,scope_id,access_title,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,true,$7,true,$8,$9,$10,$11,now(),now())`,[userId,normalizedEmail,normalizedName,normalizedRole,passwordHash,phoneDigits,tempPasswordExpiresAt,orgId,identitySubject,assignedFacility?.facility_code||null,accessTitle]);
   }catch(err){
    const message=String(err?.message||'').toLowerCase();
    if(message.includes('organization')||message.includes('organization_id')){
      return json(500,{error:'Organization setup is incomplete. Run reset standard accounts, then try again.'});
    }
    let createdViaFallback=false;
    try{
      // Fallback 1: keep organization and identity subject, drop optional temp-password columns.
      await query(`INSERT INTO users(id,email,display_name,role,password_hash,active,organization_id,identity_subject,scope_id,access_title,created_at,updated_at) VALUES($1,$2,$3,$4,$5,true,$6,$7,$8,$9,now(),now())`,[userId,normalizedEmail,normalizedName,normalizedRole,passwordHash,orgId,identitySubject,assignedFacility?.facility_code||null,accessTitle]);
      createdViaFallback=true;
    }catch(fallbackErr1){
      const fallbackMessage1=String(fallbackErr1?.message||'').toLowerCase();
      if(fallbackMessage1.includes('identity_subject')){
        // Fallback 2: older schemas without identity_subject.
        await query(`INSERT INTO users(id,email,display_name,role,password_hash,active,organization_id,scope_id,access_title,created_at,updated_at) VALUES($1,$2,$3,$4,$5,true,$6,$7,$8,now(),now())`,[userId,normalizedEmail,normalizedName,normalizedRole,passwordHash,orgId,assignedFacility?.facility_code||null,accessTitle]);
        createdViaFallback=true;
      }else{
        throw Object.assign(new Error(`User create failed: ${fallbackErr1.message||'database insert error'}`),{statusCode:500});
      }
    }
    if(createdViaFallback){
      const phoneUpdate=await query('UPDATE users SET phone=$2,updated_at=now() WHERE id=$1',[userId,phoneDigits]).then(()=>true).catch(()=>false);
      const policyUpdate=await query('UPDATE users SET must_change_password=true,password_reset_expires=$2,updated_at=now() WHERE id=$1',[userId,tempPasswordExpiresAt]).then(()=>true).catch(()=>false);
      policyEnforced=Boolean(policyUpdate);
      if(!phoneUpdate||!policyUpdate){
        warning='User created, but some security-policy columns are unavailable in this environment. Run migrations to enforce the 2-hour temporary password expiry.';
      }
    }
   }
   const createdIdentity=(await query('SELECT user_code FROM users WHERE id=$1',[userId])).rows[0];
   if(normalizedRole==='DRIVER')await query('UPDATE users SET scope_id=COALESCE(scope_id,user_code) WHERE id=$1',[userId]);
   // Record the manager's facility links (primary plus any additionals).
   // Like the optional-column fallbacks above, a link failure on a legacy
   // schema must not fail the account creation; it is reported as a warning.
   if(assignedFacility){
    let linksFailed=false;
    for(const code of assignedCodes)await query('INSERT INTO user_facilities(user_id,facility_code) VALUES($1,$2) ON CONFLICT DO NOTHING',[userId,code]).catch(()=>{linksFailed=true;});
    if(linksFailed)warning=`${warning?`${warning} `:''}User created, but the facility links could not be saved in this environment. Run migrations so the manager can open every assigned facility.`.trim();
   }
   let emailDeliveryStatus='skipped';
   try{
    const appBase=(process.env.APP_BASE_URL||'https://nexusmt.com').replace(/\/$/,'');
    const loginUrl=`${appBase}/livecare.html`;
    const expiresLabel=new Date(tempPasswordExpiresAt).toLocaleString('en-US',{timeZone:'America/New_York'});
    const loginRole=String(normalizedRole||'').toUpperCase();
    const html=`
      <h2>Welcome to Nexus Medical Transit</h2>
      <p>Your account has been created for <strong>${clean(normalizedEmail)}</strong>.</p>
      <p><strong>Your Nexus ID:</strong> ${createdIdentity.user_code}. This ID stays with your account across Nexus apps.</p>
      <p><strong>Temporary password:</strong> <code style="font-size:16px">${tempPassword}</code></p>
      <p>This temporary password expires in <strong>2 hours</strong> (${expiresLabel} ET).</p>
      <p>Sign in at <a href="${loginUrl}">${loginUrl}</a> using role <strong>${loginRole}</strong>, then change your password immediately when prompted.</p>
      <p>If you did not expect this account, contact Nexus support right away.</p>
    `;
    const emailResult=await sendEmail([normalizedEmail],'Your Nexus login credentials',html);
    emailDeliveryStatus=emailResult?.status||'skipped';
    if(emailDeliveryStatus!=='sent'){
      warning=`${warning?`${warning} `:''}Credential email was not sent automatically. Share the temporary password securely with the user.`.trim();
    }
   }catch(emailErr){
    emailDeliveryStatus='failed';
    warning=`${warning?`${warning} `:''}Credential email failed to send. Share the temporary password securely with the user.`.trim();
   }
   await audit('USER',userId,'CREATED',{userCode:createdIdentity.user_code,role:b.role,scopeId:assignedFacility?.facility_code||null,facilityCodes:assignedCodes,by:me.user_code||me.email,emailDeliveryStatus});
    return json(201,{user:{id:userId,userCode:createdIdentity?.user_code,email:b.email,name:b.name,phone:phoneDigits,role:b.role,scopeId:assignedFacility?.facility_code||null,facilityName:assignedFacility?.name||null,facilityCodes:assignedCodes,facilityNames:assignedNames,active:true,mustChangePassword:policyEnforced},tempPassword,tempPasswordExpiresAt,warning,emailDeliveryStatus});
   }catch(err){
    const message=clean(err?.message||'Failed to create user');
    return json(err?.statusCode||500,{error:err?.statusCode?message:`Create user failed: ${message}`});
   }
  }
    if(p[0]==='admin'&&p[1]==='users'&&p[2]&&p[3]==='resend-credentials'&&method==='POST'){
     const me=await requireUser(bearer(event),['ADMIN']);
     const userId=decodeURIComponent(p[2]);
     const userRes=await query('SELECT id,email,display_name,role,active FROM users WHERE id=$1 LIMIT 1',[userId]);
     const target=userRes.rows[0];
     if(DemoAccount.isDemoUser(target))return json(400,{error:'Use User Management → Manage → Issue demo password. Demo credentials are displayed to the administrator, not emailed.'});
     if(!target)return json(404,{error:'User not found'});
     if(target.active===false)return json(409,{error:'Cannot resend credentials for inactive user'});

     await query('ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password boolean DEFAULT false').catch(()=>{});
     await query('ALTER TABLE users ADD COLUMN IF NOT EXISTS password_reset_expires timestamptz').catch(()=>{});

     const tempPassword=generateTempPassword(14);
     const passwordHash=hashPassword(tempPassword);
     const tempPasswordExpiresAt=new Date(Date.now()+2*60*60*1000).toISOString();
     let warning='';
     let policyEnforced=true;

     try{
      await query('UPDATE users SET password_hash=$2,must_change_password=true,password_reset_expires=$3,updated_at=now() WHERE id=$1',[userId,passwordHash,tempPasswordExpiresAt]);
     }catch(err){
      await query('UPDATE users SET password_hash=$2,updated_at=now() WHERE id=$1',[userId,passwordHash]);
      policyEnforced=false;
      warning='User password was reset, but policy columns are unavailable in this environment. Run migrations to enforce temporary-password expiry.';
     }

     let emailDeliveryStatus='skipped';
     try{
      const appBase=(process.env.APP_BASE_URL||'https://nexusmt.com').replace(/\/$/,'');
      const loginUrl=`${appBase}/livecare.html`;
      const expiresLabel=new Date(tempPasswordExpiresAt).toLocaleString('en-US',{timeZone:'America/New_York'});
      const loginRole=String(target.role||'').toUpperCase();
      const html=`
        <h2>Nexus credentials reissued</h2>
        <p>A new temporary password was issued for your account <strong>${clean(target.email)}</strong>.</p>
        <p><strong>Temporary password:</strong> <code style="font-size:16px">${tempPassword}</code></p>
        <p>This temporary password expires in <strong>2 hours</strong> (${expiresLabel} ET).</p>
        <p>Sign in at <a href="${loginUrl}">${loginUrl}</a> using role <strong>${loginRole}</strong>, then change your password immediately.</p>
      `;
      const emailResult=await sendEmail([clean(target.email).toLowerCase()],'Your Nexus login credentials were reissued',html);
      emailDeliveryStatus=emailResult?.status||'skipped';
      if(emailDeliveryStatus!=='sent'){
        warning=`${warning?`${warning} `:''}Credential email was not sent automatically. Share the temporary password securely with the user.`.trim();
      }
     }catch(emailErr){
      emailDeliveryStatus='failed';
      warning=`${warning?`${warning} `:''}Credential email failed to send. Share the temporary password securely with the user.`.trim();
     }

       if(emailDeliveryStatus!=='sent'){
        try{
         const adminRecipients=buildEmailRecipients([process.env.COMPANY_EMAIL||'',process.env.NEXUS_ADMIN_EMAIL||'']);
         if(adminRecipients.length){
          const statusLabel=String(emailDeliveryStatus||'unknown').toUpperCase();
          const alertHtml=`
            <h2>Nexus credential delivery alert</h2>
            <p>Resent credentials could not be auto-delivered.</p>
            <p><strong>User:</strong> ${clean(target.display_name||target.email)}</p>
            <p><strong>Email:</strong> ${clean(target.email)}</p>
            <p><strong>Status:</strong> ${statusLabel}</p>
            <p><strong>Issued by:</strong> ${clean(me.email)}</p>
            <p><strong>Expires at:</strong> ${new Date(tempPasswordExpiresAt).toLocaleString('en-US',{timeZone:'America/New_York'})} ET</p>
            <p>Please deliver credentials to the user through a secure fallback channel.</p>
          `;
          await sendEmail(adminRecipients,'ALERT: Credential resend email not delivered',alertHtml);
         }
        }catch(alertErr){}
       }

     await audit('USER',userId,'CREDENTIALS_REISSUED',{by:me.email,email:target.email,role:target.role,emailDeliveryStatus,policyEnforced});
     return json(200,{ok:true,user:{id:String(target.id),email:target.email,name:target.display_name,role:target.role,mustChangePassword:policyEnforced},tempPassword,tempPasswordExpiresAt,emailDeliveryStatus,warning});
    }
  // DriveFlex requests are recruitment/scheduling records, not authorization to begin a shift.
  if(p[0]==='driveflex'&&p[1]==='shifts'){
   const u=await requireUser(bearer(event),['DRIVER','ADMIN','DISPATCHER']);
   const isStaff=['ADMIN','DISPATCHER'].includes(u.role);
   if(method==='GET'&&p.length===2){
    const rows=await query("SELECT id,start_at,end_at,service_level,operating_area,vehicle_unit,status FROM driveflex_open_shifts WHERE status='OPEN' AND start_at>now() ORDER BY start_at LIMIT 50");
    return json(200,{shifts:rows.rows});
   }
   if(method==='POST'&&p.length===2){
    if(!isStaff)return json(403,{error:'Only dispatch may publish shifts'});
    const b=parseBody(event),start=new Date(b.startAt),end=new Date(b.endAt);
    if(!Number.isFinite(start.valueOf())||!Number.isFinite(end.valueOf())||start<=new Date()||end<=start||end-start>24*3600000)return json(400,{error:'Provide a valid future shift (24 hours maximum)'});
    if(!['AMBULATORY','WHEELCHAIR','EMT'].includes(b.serviceLevel)||!clean(b.operatingArea)||clean(b.operatingArea).length>100)return json(400,{error:'Invalid service level or area'});
    const result=await query("INSERT INTO driveflex_open_shifts(created_by,start_at,end_at,service_level,operating_area,vehicle_unit) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,status",[u.id,start.toISOString(),end.toISOString(),b.serviceLevel,clean(b.operatingArea),clean(b.vehicleUnit)||null]);
    return json(201,{shift:result.rows[0]});
   }
   if(method==='POST'&&p[3]==='request'&&p.length===4){
    if(u.role!=='DRIVER')return json(403,{error:'Driver account required'});
    const result=await query(`INSERT INTO driveflex_shift_requests(shift_id,driver_id)
       SELECT s.id,$2 FROM driveflex_open_shifts s WHERE s.id=$1::uuid AND s.status='OPEN' AND s.start_at>now()
       ON CONFLICT(shift_id,driver_id) DO NOTHING RETURNING id,status`,[p[2],u.id]);
    if(!result.rows.length)return json(409,{error:'Shift unavailable or already requested'});
    return json(201,{request:result.rows[0],message:'Request submitted. Dispatch approval is required; no shift has been assigned.'});
   }
   if(method==='GET'&&p[2]==='requests'&&p.length===3){
    const rows=isStaff?await query("SELECT r.id,r.driver_id,r.shift_id,r.status,r.created_at,s.start_at,s.end_at,s.service_level FROM driveflex_shift_requests r JOIN driveflex_open_shifts s ON s.id=r.shift_id ORDER BY r.created_at DESC LIMIT 100"):await query("SELECT r.id,r.shift_id,r.status,r.created_at,s.start_at,s.end_at,s.service_level FROM driveflex_shift_requests r JOIN driveflex_open_shifts s ON s.id=r.shift_id WHERE r.driver_id=$1 ORDER BY r.created_at DESC LIMIT 50",[u.id]);
    return json(200,{requests:rows.rows});
   }
   if(method==='POST'&&p[2]==='requests'&&p[4]==='review'&&p.length===5){
    if(!isStaff)return json(403,{error:'Only dispatch can review requests'});
    const body=parseBody(event),decision=clean(body.decision).toUpperCase();
    if(!['APPROVED','REJECTED'].includes(decision))return json(400,{error:'Invalid decision'});
    if(decision==='APPROVED'){
     // Conservative preapproval gate: active employee, driver role and no
     // overlap with the existing recurring employee roster. Credential/vehicle
     // validation remains a separate mandatory operational process.
     const check=await query(`SELECT r.driver_id,s.start_at,s.end_at,s.service_level,
       EXISTS(SELECT 1 FROM employees e JOIN users usr ON usr.id=e.user_id
         WHERE e.user_id=r.driver_id AND e.role='DRIVER' AND e.active=true AND usr.active=true
         AND (usr.role='DRIVER' OR EXISTS(SELECT 1 FROM user_role_requests rr WHERE rr.user_id=usr.id AND rr.role='DRIVER' AND rr.status='APPROVED'))) AS active_driver,
       EXISTS(SELECT 1 FROM employees e JOIN employee_shifts es ON es.employee_id=e.id
         CROSS JOIN LATERAL generate_series(date(s.start_at AT TIME ZONE 'America/New_York'),
           date(s.end_at AT TIME ZONE 'America/New_York'),interval '1 day') slot(day)
         WHERE e.user_id=r.driver_id AND es.active=true
           AND es.weekday_iso=EXTRACT(ISODOW FROM slot.day)::int
           AND es.effective_start_date<=slot.day::date
           AND (es.effective_end_date IS NULL OR es.effective_end_date>=slot.day::date)
           AND (slot.day::timestamp+es.start_time::time) <
             (s.end_at AT TIME ZONE 'America/New_York')
           AND (slot.day::timestamp+es.end_time::time) >
             (s.start_at AT TIME ZONE 'America/New_York')) AS roster_conflict
       FROM driveflex_shift_requests r JOIN driveflex_open_shifts s ON s.id=r.shift_id
       WHERE r.id=$1::uuid AND r.status='REQUESTED' AND s.status='OPEN' AND s.start_at>now()`,[p[3]]);
     if(!check.rows.length)return json(409,{error:'Request no longer available'});
     if(!check.rows[0].active_driver)return json(409,{error:'Driver is not an active authorized employee driver'});
     // Reuse Nexus training approvals and fleet registry for provisional scheduling.
     const eligibility=await query(`SELECT
       EXISTS(SELECT 1 FROM training_assignments a
         JOIN driveflex_shift_requests r ON r.driver_id=a.user_id
         WHERE r.id=$1::uuid) AS has_training,
       NOT EXISTS(SELECT 1 FROM training_assignments a
         JOIN driveflex_shift_requests r ON r.driver_id=a.user_id
         WHERE r.id=$1::uuid
           AND (a.acknowledged_at IS NULL OR
                (a.requires_verification AND a.verified_at IS NULL))) AS training_complete,
       EXISTS(SELECT 1 FROM driveflex_open_shifts sh JOIN vehicles v ON v.unit_number=sh.vehicle_unit
         WHERE sh.id=(SELECT shift_id FROM driveflex_shift_requests WHERE id=$1::uuid)
           AND v.active=true AND v.status='AVAILABLE'
           AND (v.metadata->>'inspection_expiry') ~ '^\\d{4}-\\d{2}-\\d{2}$'
           AND (v.metadata->>'insurance_expiry') ~ '^\\d{4}-\\d{2}-\\d{2}$'
           AND (v.metadata->>'inspection_expiry')::date >= (sh.end_at AT TIME ZONE 'America/New_York')::date
           AND (v.metadata->>'insurance_expiry')::date >= (sh.end_at AT TIME ZONE 'America/New_York')::date
           AND CASE sh.service_level
             WHEN 'AMBULATORY' THEN (v.metadata->'compatible_services') ? 'ambulatory'
             WHEN 'WHEELCHAIR' THEN (v.metadata->'compatible_services') ? 'wheelchair'
               AND COALESCE((v.metadata->>'wheelchair_capacity') ~ '^[0-9]+$',false)
               AND CASE WHEN (v.metadata->>'wheelchair_capacity') ~ '^[0-9]+$'
                        THEN (v.metadata->>'wheelchair_capacity')::int>0 ELSE false END
             ELSE false END
       ) AS vehicle_ready`,[p[3]]);
     if(!eligibility.rows[0]?.has_training||!eligibility.rows[0]?.training_complete)
       return json(409,{error:'Existing Nexus training assignments must be completed and verified before approval'});
     if(!eligibility.rows[0]?.vehicle_ready)
       return json(409,{error:'Vehicle not verified as ready in the existing Nexus fleet system'});
     if(check.rows[0].service_level==='EMT')
       return json(409,{error:'EMT shifts require separate clinical credential review before scheduling'});

     if(check.rows[0].roster_conflict)return json(409,{error:'Driver has an overlapping existing roster shift'});
     // Conservative fail-closed conflict check: a driver with a scheduled
     // patient booking on the proposed local calendar date cannot receive an
     // additional provisional shift until dispatch reconciles the itinerary.
     const booked=await query(`SELECT EXISTS(
       SELECT 1 FROM bookings b WHERE b.driver_user_id=$1::uuid
       AND b.trip_date BETWEEN ($2::timestamptz AT TIME ZONE 'America/New_York')::date
                           AND ($3::timestamptz AT TIME ZONE 'America/New_York')::date
       AND b.status IN ('ASSIGNED','SCHEDULED','EN_ROUTE','ARRIVED_PICKUP','PICKED_UP','IN_PROGRESS')
     ) AS assigned_booking`,[check.rows[0].driver_id,check.rows[0].start_at,check.rows[0].end_at]);
     if(booked.rows[0]?.assigned_booking)return json(409,{error:'Driver has an existing patient booking on this date. Reconcile dispatch before approval.'});

    }
    const result=await query(`UPDATE driveflex_shift_requests r SET status=$2,reviewed_by=$3,reviewed_at=now()
       FROM driveflex_open_shifts s WHERE r.id=$1::uuid AND r.shift_id=s.id AND r.status='REQUESTED'
       AND s.status='OPEN' AND s.start_at>now() RETURNING r.id,r.status`,[p[3],decision,u.id]);
    if(!result.rows.length)return json(409,{error:'Request already processed or shift unavailable'});
    return json(200,{request:result.rows[0],message:'Decision recorded. Separate roster and credential approval remains required before work begins.'});
   }
  }
  if(p[0]==='driver'&&p[1]==='assignments'&&method==='GET'){
   const token=bearer(event);
   let u;
   try{
    u=await requireUser(token,['DRIVER','ADMIN','DISPATCHER']);
   }catch(err){
    const fallbackSession=getFallbackSession(token);
    if(fallbackSession?.user?.role==='DRIVER'){
     return json(200,{assignments:getFallbackAssignments(fallbackSession.user).map(mapBooking)});
    }
    throw err;
   }
   const driverName=clean(u.display_name||u.email||'');
   const scopeId=clean(u.scope_id||u.scopeId||'');
   await query(
    `WITH marked AS (
       UPDATE bookings
       SET status='MISSED', updated_at=now()
       WHERE (driver_user_id=$3::uuid OR (driver_user_id IS NULL AND ((driver_name IS NOT NULL AND lower(trim(driver_name))=lower(trim($1))) OR (driver_scope_id IS NOT NULL AND driver_scope_id=$2))))
         AND status IN ('ASSIGNED','SCHEDULED','REQUESTED','SUBMITTED','PENDING_DISPATCH_CONFIRMATION')
         AND (trip_date::text || ' ' || COALESCE(trip_time::text,'00:00'))::timestamp < now()
       RETURNING reference
     )
     INSERT INTO trip_status_history(booking_reference,status,status_label,note,actor)
     SELECT reference,'MISSED','missed','Trip auto-marked as MISSED because scheduled time passed without completion.','SYSTEM'
     FROM marked`,
    [driverName,scopeId,u.id]
   );
  const sql=`SELECT * FROM bookings WHERE (driver_user_id=$3::uuid OR (driver_user_id IS NULL AND ((driver_name IS NOT NULL AND lower(trim(driver_name))=lower(trim($1))) OR (driver_scope_id IS NOT NULL AND driver_scope_id=$2)))) AND upper(status) IN ('MOCK','ASSIGNED','SCHEDULED','REQUESTED','SUBMITTED','PENDING_DISPATCH_CONFIRMATION','EN_ROUTE','ARRIVED_PICKUP','PATIENT_ON_BOARD','DEPARTED','ARRIVED_DESTINATION','DELIVERED','COMPLETED','NO_SHOW','MISSED','CANCELLED') ORDER BY trip_date,trip_time,created_at`;
   const r=await query(sql,[driverName,scopeId,u.id]);
   return json(200,{assignments:await TripTiming.loadInstructions(await mapBookingsWithIntakeAudit(r.rows),query)});
  }
  // Admin: toggle user active/inactive
  // Admin: audit log
  if(p[0]==='admin'&&p[1]==='audit-log'&&method==='GET'){
   await requireUser(bearer(event),['ADMIN']);
    const queryParams=event.queryStringParameters||{};
    const limit=Math.min(Number(queryParams.limit)||100,500);
    const since=queryParams.since;
    const action=clean(queryParams.action).toUpperCase();
    const entityType=clean(queryParams.entityType).toUpperCase();
    const entityId=clean(queryParams.entityId);
    const q=clean(queryParams.q);
    let sql='SELECT * FROM audit_log';
    const params=[];
    const where=[];
    if(since){
     params.push(since);
     where.push(`created_at >= $${params.length}`);
    }
    if(action){
     params.push(action);
     where.push(`upper(action) = $${params.length}`);
    }
    if(entityType){
     params.push(entityType);
     where.push(`upper(entity_type) = $${params.length}`);
    }
    if(entityId){
     params.push(entityId);
     where.push(`cast(entity_id as text) = $${params.length}`);
    }
    if(q){
     params.push(`%${q}%`);
     where.push(`(cast(entity_id as text) ILIKE $${params.length} OR cast(changes as text) ILIKE $${params.length})`);
    }
    if(where.length)sql+=` WHERE ${where.join(' AND ')}`;
   sql+=` ORDER BY created_at DESC LIMIT ${limit}`;
   const r=await query(sql,params);
   return json(200,{entries:r.rows.map(e=>({id:String(e.id||''),entityType:e.entity_type,entityId:String(e.entity_id||''),action:e.action,changes:e.changes,createdAt:e.created_at}))});
  }
  if(p[0]==='facilities'&&method==='GET'){const u=await requireUser(bearer(event),['ADMIN','DISPATCHER','FACILITY']);const codes=u.role==='FACILITY'?await facilityCodesForUser(query,u):null;const r=await query(codes?'SELECT * FROM facilities WHERE facility_code = ANY($1::text[]) ORDER BY (facility_code=$2) DESC,name':'SELECT * FROM facilities ORDER BY name',codes?[codes,u.scope_id]:[]);return json(200,{facilities:r.rows})}
  if(p[0]==='patients'&&method==='GET'){const u=await requireUser(bearer(event),['ADMIN','DISPATCHER','FACILITY']);const codes=u.role==='FACILITY'?await facilityCodesForUser(query,u):null;const r=await query(codes?'SELECT * FROM patients WHERE facility_code = ANY($1::text[]) AND active=true ORDER BY display_name':'SELECT * FROM patients WHERE active=true ORDER BY display_name',codes?[codes]:[]);return json(200,{patients:r.rows})}
  // Update trip details/status.
  // - Authenticated DRIVER/DISPATCHER/ADMIN path: status/vehicle updates via token.
  // - Passenger path: requires booking phone verification and allows contact/detail edits.
  if(p[0]==='bookings'&&p[1]&&p[2]==='payment'&&p[3]==='confirm-full'&&method==='POST'){
   const u=await requireUser(bearer(event),['DRIVER','ADMIN','DISPATCHER']);
   const ref=decodeURIComponent(p[1]);
   const found=await query('SELECT * FROM bookings WHERE reference=$1',[ref]);
   if(!found.rows[0])return json(404,{error:'Booking not found'});
   if(u.role==='DRIVER'&&clean(found.rows[0].driver_scope_id)&&clean(found.rows[0].driver_scope_id)!==clean(u.scope_id))return json(403,{error:'This trip is not assigned to you.'});
   if(clean(found.rows[0].payer_type).toUpperCase()!=='SELF_PAY')return json(409,{error:'Driver payment confirmation applies only to self-pay trips.'});
   const updated=await query("UPDATE bookings SET payment_status='PAID_IN_FULL',balance_due=0,paid_in_full_at=now(),payment_confirmed_at=now(),payment_confirmed_by=$2,updated_at=now() WHERE reference=$1 RETURNING *",[ref,u.email||u.display_name||u.role]);
   await audit('BOOKING',ref,'FULL_PAYMENT_CONFIRMED',{by:u.email||u.role,source:'DRIVER_APP'});
   const paymentNotifications=await sendPaymentTripConfirmation(updated.rows[0],{paymentMode:'full',amountPaid:Number(updated.rows[0].estimated_fare||0),balanceDue:0}).catch(()=>({status:'failed'}));
   return json(200,{booking:mapBooking(updated.rows[0]),notifications:paymentNotifications,message:'Full payment confirmed'});
  }
  if(p[0]==='bookings'&&p[1]&&p[2]==='update'&&method==='POST'){
   const ref=decodeURIComponent(p[1]);
   const token=bearer(event);
   const b=parseBody(event);
    const earlyPickupReason=clean(b.earlyPickupReason||b.earlyPickupRequestReason||b.earlyPickupNote||b.note||'');
   if(token){
    if(typeof token==='string'&&token.startsWith('fb.')){
     const fallbackSession=getFallbackSession(token);
     if(!fallbackSession)return json(401,{error:'Session expired or invalid'});
    const role=String(fallbackSession.user?.role||'').toUpperCase();
     if(!['DRIVER','ADMIN','DISPATCHER'].includes(role))return json(403,{error:'Forbidden'});
     const statusInput=b.status?String(b.status).toUpperCase().replaceAll('-','_'):null;
     if(role==='DRIVER'&&!statusInput)return json(400,{error:'Status is required'});
     if(role==='DRIVER'&&(b.name||b.service||b.pickup||b.destination||b.email||b.alternatePhone||b.alternateEmail||Object.prototype.hasOwnProperty.call(b,'estimatedFare')))return json(403,{error:'Drivers may only update trip status and vehicle data'});
     const currentFallback=getFallbackAssignments(fallbackSession.user).find((item)=>String(item.reference)===String(ref));
     if(!currentFallback)return json(404,{error:'Booking not found'});
     if(statusInput==='PATIENT_READY')return json(200,{booking:{...mapBooking(currentFallback),patientReadyAt:new Date().toISOString()},message:'Patient readiness recorded for this demo session.'});
     if(statusInput==='EN_ROUTE'){
      const startPolicy=getTripStartPolicy(currentFallback,earlyPickupReason);
      if(!startPolicy.allowed)return json(409,{error:startPolicy.message});
     }
    const updatedFallback=updateFallbackAssignmentStatus({email:fallbackSession.user?.email},ref,statusInput||'',{earlyPickupReason});
     if(!updatedFallback)return json(404,{error:'Booking not found'});
     return json(200,{booking:mapBooking(updatedFallback),message:'Trip updated successfully'});
    }

    const u=await requireUser(token,['DRIVER','ADMIN','DISPATCHER']);
    if(u.role==='DRIVER'&&(b.name||b.service||b.pickup||b.destination||b.email||b.alternatePhone||b.alternateEmail||Object.prototype.hasOwnProperty.call(b,'estimatedFare')))return json(403,{error:'Drivers may only update trip status and vehicle data'});
    const statusInput=b.status?String(b.status).toUpperCase().replaceAll('-','_'):null;
    const vehicleUnitInput=clean(b.vehicleUnit)||null;
    const driverNameInput=u.role==='DRIVER'?(clean(u.display_name||u.email||'Driver')||null):(clean(b.driverName)||null);
    const driverScopeInput=u.role==='DRIVER'?(clean(u.scope_id||u.scopeId||null)||null):null;
    const currentBooking=await query('SELECT * FROM bookings WHERE reference=$1',[ref]);
    if(!currentBooking.rows[0])return json(404,{error:'Booking not found'});
    if(u.role==='DRIVER'&&MockAssignments.isMock(currentBooking.rows[0]))return json(409,{error:'Mock assignments are for review only.'});
    const assignedDriver=currentBooking.rows[0].driver_user_id?clean(currentBooking.rows[0].driver_user_id)===clean(u.id):currentBooking.rows[0].driver_scope_id?clean(currentBooking.rows[0].driver_scope_id)===clean(u.scope_id):clean(currentBooking.rows[0].driver_name)===clean(u.display_name||u.email);
    if(u.role==='DRIVER'&&!assignedDriver)return json(403,{error:'This trip is not assigned to you.'});
    if(statusInput==='PATIENT_READY'){
     if(currentBooking.rows[0].status!=='ARRIVED_PICKUP')return json(409,{error:'Arrive at pickup before marking the patient ready.'});
     const ready=await query(`UPDATE bookings SET timing_plan=jsonb_set(COALESCE(timing_plan,'{}'::jsonb),'{patientReadyAt}',to_jsonb(now()::text)),updated_at=now() WHERE reference=$1 AND status='ARRIVED_PICKUP' AND timing_plan->>'patientReadyAt' IS NULL RETURNING *`,[ref]);
     if(ready.rows[0])await query("INSERT INTO trip_status_history(booking_reference,status,status_label,actor) VALUES($1,'PATIENT_READY','Patient ready',$2)",[ref,u.display_name||u.email]);
     const row=ready.rows[0]||currentBooking.rows[0];
     return json(200,{booking:{...mapBooking(row),patientReadyAt:row.timing_plan?.patientReadyAt},message:'Patient readiness recorded.'});
    }
    if(statusInput==='PATIENT_ON_BOARD'&&requiresFullPaymentBeforeBoarding(currentBooking.rows[0]))return json(409,{error:'Full payment must be confirmed before a self-pay passenger can board.'});
    if(statusInput==='EN_ROUTE'){
     if(u.role==='DRIVER'){
      const clock=operatingClock();
      const coverage=await query(buildDriverAvailabilitySql()+` AND u.id=$4::uuid`,[clock.weekday,clock.time,clock.date,u.id]);
      if(!Number(coverage.rows[0]?.driver_count))return json(409,{error:'Your driver schedule is inactive or does not cover this time. Contact dispatch before starting a trip.'});
     }
     const startPolicy=getTripStartPolicy(currentBooking.rows[0],earlyPickupReason);
     if(!startPolicy.allowed)return json(409,{error:startPolicy.message});
    }
    const updated=await query(`UPDATE bookings SET timing_plan=CASE WHEN $2='ARRIVED_PICKUP' AND status<>'ARRIVED_PICKUP' THEN COALESCE(timing_plan,'{}'::jsonb)-'patientReadyAt' ELSE timing_plan END,status=COALESCE($2,status),vehicle_unit=COALESCE($3,vehicle_unit),driver_name=COALESCE($4,driver_name),driver_scope_id=COALESCE($5,driver_scope_id),updated_at=now() WHERE reference=$1 RETURNING *`,[ref,statusInput,vehicleUnitInput,driverNameInput,driverScopeInput]);
    if(!updated.rows[0])return json(404,{error:'Booking not found'});
    const note=earlyPickupReason||null;
    await query('INSERT INTO trip_status_history(booking_reference,status,status_label,note,actor) VALUES($1,$2,$3,$4,$5)',[ref,updated.rows[0].status,statusLabel(updated.rows[0].status),note,u.display_name||u.email||u.role]);
    await audit('BOOKING',ref,'UPDATED',{by:u.role,status:updated.rows[0].status,vehicleUnit:updated.rows[0].vehicle_unit||null});
    const notifications=await sendTripStakeholderUpdate(currentBooking.rows[0],updated.rows[0],u,note||`Trip updated by ${u.display_name||u.email||u.role}`).catch(()=>({status:'failed'}));
    const facilityInvoice=statusInput==='COMPLETED'?await issueFacilityCompletionInvoice(updated.rows[0]).catch(err=>({status:'failed',error:err.message})):null;
    return json(200,{booking:mapBooking(updated.rows[0]),notifications,facilityInvoice,message:'Trip updated successfully'});
   }

   const phone=clean(b.phone);if(!phone)return json(400,{error:'Phone number is required to update'});
   const r=await query('SELECT * FROM bookings WHERE reference=$1 AND regexp_replace(phone,\'\\D\',\'\',\'g\')=regexp_replace($2,\'\\D\',\'\',\'g\')',[ref,phone]);
   if(!r.rows[0])return json(404,{error:'Booking not found or phone number does not match'});
   if(['CANCELLED','COMPLETED','IN_TRANSIT','ARRIVED'].includes(r.rows[0].status))return json(400,{error:`Cannot update a booking with status: ${r.rows[0].status}`});
   // Validate email if provided
   if(b.email){const emailPattern=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;if(!emailPattern.test(b.email.trim()))return json(400,{error:'Please enter a valid email address'});}
   if(b.alternateEmail){const emailPattern=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;if(!emailPattern.test(b.alternateEmail.trim()))return json(400,{error:'Please enter a valid alternate email address'});}
   // Validate alternate phone if provided
   if(b.alternatePhone&&!normalizeE164(b.alternatePhone))return json(400,{error:'Enter the alternate phone with country code, such as +1 240 555 0101'});
   const updated=await query('UPDATE bookings SET name=$2,service=$3,pickup=$4,destination=$5,email=$6,alternate_phone=$7,alternate_email=$8,last_updated_by=\'passenger\',last_updated_at=now(),updated_at=now() WHERE reference=$1 RETURNING *',[ref,clean(b.name)||r.rows[0].name,clean(b.service)||r.rows[0].service,clean(b.pickup)||r.rows[0].pickup,clean(b.destination)||r.rows[0].destination,clean(b.email)||r.rows[0].email,clean(b.alternatePhone)||r.rows[0].alternate_phone||null,clean(b.alternateEmail)||r.rows[0].alternate_email||null]);
   await query('INSERT INTO trip_status_history(booking_reference,status,status_label,note,actor) VALUES($1,$2,$3,$4,$5)',[ref,r.rows[0].status,statusLabel(r.rows[0].status),'Trip details updated by passenger','PASSENGER']);
   await audit('BOOKING',ref,'DETAILS_UPDATED',{updatedFields:Object.keys(b).filter(k=>['name','service','pickup','destination','email','alternatePhone','alternateEmail'].includes(k))});
   const booking=mapBooking(updated.rows[0]);
   const notifications=await sendTripStakeholderUpdate(r.rows[0],updated.rows[0],{display_name:'Passenger'},'Trip contact or route details updated').catch(()=>({status:'failed'}));
   return json(200,{booking,notifications,message:'Trip details updated successfully'});
  }
  if(p[0]==='admin'&&p[1]==='brokers'&&method==='POST'){
   const u=await requireUser(bearer(event),['ADMIN']);
   const b=parseBody(event);required(b,['name','contact_email','net_terms_days']);
   const r=await query('INSERT INTO brokers(name,contact_email,contact_person,contact_phone,net_terms_days,notes) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(name) DO NOTHING RETURNING *',[clean(b.name),clean(b.contact_email),clean(b.contact_person)||null,clean(b.contact_phone)||null,Number(b.net_terms_days)||30,clean(b.notes)||null]);
   if(!r.rows[0])return json(409,{error:'Broker name already exists'});
   await audit('BROKER',r.rows[0].id,'CREATED',{name:b.name,email:b.contact_email});
   return json(201,{broker:r.rows[0]});
  }
  if(p[0]==='admin'&&p[1]==='brokers'&&method==='GET'){
   await requireUser(bearer(event),['ADMIN','DISPATCHER','EXECUTIVE','BILLING']);
   const r=await query('SELECT * FROM brokers WHERE status=$1 ORDER BY name',['ACTIVE']);
   return json(200,{brokers:r.rows});
  }
  if(p[0]==='admin'&&p[1]==='brokers'&&p[2]&&method==='GET'){
   await requireUser(bearer(event),['ADMIN','DISPATCHER','EXECUTIVE','BILLING']);
   const brokerId=Number(p[2]);
   const r=await query('SELECT * FROM brokers WHERE id=$1',[brokerId]);
   if(!r.rows[0])return json(404,{error:'Broker not found'});
   const rates=await query('SELECT * FROM broker_rates WHERE broker_id=$1 AND effective_to IS NULL ORDER BY service',[brokerId]);
   return json(200,{broker:r.rows[0],rates:rates.rows});
  }
  if(p[0]==='admin'&&p[1]==='brokers'&&p[2]&&method==='PATCH'){
   const u=await requireUser(bearer(event),['ADMIN']);
   const brokerId=Number(p[2]);
   const b=parseBody(event);
   const r=await query('UPDATE brokers SET contact_person=COALESCE($2,contact_person),contact_phone=COALESCE($3,contact_phone),net_terms_days=COALESCE($4,net_terms_days),notes=COALESCE($5,notes),updated_at=now() WHERE id=$1 RETURNING *',[brokerId,clean(b.contact_person)||null,clean(b.contact_phone)||null,Number(b.net_terms_days)||null,clean(b.notes)||null]);
   if(!r.rows[0])return json(404,{error:'Broker not found'});
   await audit('BROKER',brokerId,'UPDATED',{fields:Object.keys(b)});
   return json(200,{broker:r.rows[0]});
  }
  if(p[0]==='admin'&&p[1]==='brokers'&&p[2]&&p[3]==='rates'&&method==='POST'){
   const u=await requireUser(bearer(event),['ADMIN']);
   const brokerId=Number(p[2]);
   const b=parseBody(event);required(b,['service','base_rate','per_mile_rate']);
   const r=await query('UPDATE broker_rates SET effective_to=now() WHERE broker_id=$1 AND service=$2 AND effective_to IS NULL',[brokerId,clean(b.service)]);
   const nr=await query('INSERT INTO broker_rates(broker_id,service,base_rate,per_mile_rate,notes) VALUES($1,$2,$3,$4,$5) RETURNING *',[brokerId,clean(b.service),Number(b.base_rate),Number(b.per_mile_rate),clean(b.notes)||null]);
   await audit('BROKER',brokerId,'RATE_UPDATED',{service:b.service,baseRate:b.base_rate,perMileRate:b.per_mile_rate});
   return json(201,{rate:nr.rows[0]});
  }
  if(p.join('/')==='broker-requests'&&method==='POST'){
   const b=parseBody(event);required(b,['pickup','destination','trip_date','trip_time','service','broker_quoted_rate']);
   const schedule=NexusFare.resolveTripSchedule({date:b.trip_date,intakePayload:b});
   if(schedule.tripType==='ROUND_TRIP'&&schedule.returnTimePending&&b.return_timing!=='WILL_CALL')return json(400,{error:'Enter the broker return pickup time or select will-call.'});
   if(schedule.tripType==='ROUND_TRIP'&&!schedule.returnTripDate)return json(400,{error:'Return date is required.'});
   let brokerId=null;
   if(b.broker_id)brokerId=Number(b.broker_id);
   const platformRate=NexusFare.calculateEstimate({service:b.service,date:b.trip_date,time:b.pickup_time||b.trip_time,appointmentTime:b.trip_time,createdAt:new Date().toISOString(),bookingSource:'BROKER',...schedule,intakePayload:b,distanceMiles:b.distance_miles||0},await readPlatformSettings()).discountedTotal;
   b.platform_calculated_rate=platformRate;
   const brokerRate=Number(b.broker_quoted_rate)||0;
   const delta=brokerRate-platformRate;
    const r=await query('INSERT INTO broker_requests(broker_id,booking_reference,broker_name,service,pickup,destination,pickup_lat,pickup_lng,destination_lat,destination_lng,trip_date,trip_time,broker_quoted_rate,platform_calculated_rate,rate_delta,variance,submission_method,submitted_by,request_status,parsed_payload,patient_name,referral_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21,$22) RETURNING *',[brokerId,clean(b.booking_reference)||null,clean(b.broker_name)||'Unknown',clean(b.service),clean(b.pickup),clean(b.destination),Number(b.pickup_lat)||null,Number(b.pickup_lng)||null,Number(b.destination_lat)||null,Number(b.destination_lng)||null,b.trip_date,b.trip_time,brokerRate,platformRate,delta,delta,clean(b.submission_method)||'FORM',clean(b.submitted_by||b.submitter_email)||'ANONYMOUS','PENDING_DISPATCH_CONFIRMATION',JSON.stringify({...b,trip_type:schedule.tripType,return_trip_date:schedule.returnTripDate,return_trip_time:schedule.returnTripTime}),clean(b.patient_name)||null,clean(b.referral_id)||null]);
   const req=r.rows[0];
   let requestState=req;
   try{
    const autoBookResult=await createBookingFromBrokerRequest(b,req);
    requestState=(await query('SELECT * FROM broker_requests WHERE id=$1',[req.id])).rows[0];
    if(autoBookResult.autoAssignResult?.assigned){
     await sendBrokerRequestToDispatch(requestState).catch(e=>console.error('[BROKER_NOTIFY]',e.message));
    }else{
     await sendBrokerRequestToDispatch(requestState).catch(e=>console.error('[BROKER_NOTIFY]',e.message));
    }
   }catch(e){console.error('[BROKER_AUTO_BOOK]',e.message);}
   const submitterEmail=clean(b.submitted_by)||clean(b.contact_email)||null;
   if(submitterEmail){
    await sendBrokerRequestConfirmation(requestState,submitterEmail,clean(b.broker_name)||'Broker request').catch(e=>console.error('[BROKER_CONFIRM]',e.message));
   }
   const confirmationMessage='Your broker request has been received and is pending dispatch confirmation. It will be finalized once dispatch completes the booking.';
   await audit('BROKER_REQUEST',req.id,'SUBMITTED',{method:b.submission_method,broker:b.broker_name,autoBooked:false});
   return json(201,{request:requestState,autoConfirmed:false,autoBooked:false,bookingReference:requestState.booking_reference||null,clientMessage:confirmationMessage,message:confirmationMessage});
  }
  if(p[0]==='admin'&&p[1]==='broker-requests'&&method==='GET'){
   await requireUser(bearer(event),['ADMIN','DISPATCHER']);
   const status=event.queryStringParameters?.status||'AUTO_CONFIRMED';
   const r=await query('SELECT * FROM broker_requests WHERE request_status=$1 ORDER BY created_at DESC LIMIT 200',[clean(status)]);
   return json(200,{requests:r.rows});
  }
  if(p[0]==='admin'&&p[1]==='broker-requests'&&p[2]&&method==='PATCH'){
   const u=await requireUser(bearer(event),['ADMIN','DISPATCHER']);
   const reqId=Number(p[2]);
   const b=parseBody(event);required(b,['dispatch_status']);
   const r=await query('UPDATE broker_requests SET request_status=$2,dispatch_reviewed=true,dispatch_reviewed_at=now(),dispatch_reviewed_by=$3,dispatch_notes=$4,updated_at=now() WHERE id=$1 RETURNING *',[reqId,clean(b.dispatch_status),u.display_name,clean(b.dispatch_notes)||null]);
   if(!r.rows[0])return json(404,{error:'Request not found'});
   let requestState=r.rows[0];
   if(clean(b.dispatch_status)==='APPROVED'&&!requestState.booking_reference){
    try{
     const autoBookResult=await createBookingFromBrokerRequest({broker_name:requestState.broker_name,service:requestState.service,pickup:requestState.pickup,destination:requestState.destination,trip_date:requestState.trip_date,trip_time:requestState.trip_time,broker_quoted_rate:requestState.broker_quoted_rate,platform_calculated_rate:requestState.platform_calculated_rate,booking_reference:requestState.booking_reference},requestState);
     requestState=(await query('SELECT * FROM broker_requests WHERE id=$1',[reqId])).rows[0];
     if(autoBookResult.autoAssignResult?.assigned){
      await sendBrokerRequestToDispatch(requestState).catch(e=>console.error('[BROKER_NOTIFY]',e.message));
     }
    }catch(e){console.error('[BROKER_AUTO_BOOK_APPROVAL]',e.message);}
   }
   if(clean(b.dispatch_status)==='APPROVED' || clean(b.dispatch_status)==='BOOKED' || clean(b.dispatch_status)==='COMPLETED'){
    const submitterEmail=clean(requestState.submitted_by)||clean(requestState.contact_email)||null;
    if(submitterEmail){
     await sendBrokerRequestDispatchNotifications(requestState,submitterEmail,requestState.broker_name||'Broker request').catch(e=>console.error('[BROKER_DISPATCH_NOTIFY]',e.message));
    }
   }
   await audit('BROKER_REQUEST',reqId,'REVIEWED',{status:b.dispatch_status,reviewedBy:u.display_name});
   return json(200,{request:requestState});
  }
  // ========== TRANSPORTATION COMPANIES ==========
  if(p.join('/')==='transportation-companies'&&method==='GET'){
   const DEFAULT_COMPANIES=[
    {id:'modivcare',name:'Modivcare',category:'Medicaid Broker',headquarters:'Denver, Colorado',website:'https://www.modivcare.com',providerPortal:'https://www.modivcare.com/transportation-providers-contact-us',states:['National'],services:['Ambulatory','Wheelchair','Stretcher','BLS'],acceptingProviders:true},
    {id:'mtm',name:'MTM',category:'Medicaid Broker',headquarters:'Lake Saint Louis, Missouri',website:'https://www.mtm-inc.net',states:['National'],services:['Ambulatory','Wheelchair','Stretcher'],acceptingProviders:true},
    {id:'access2care',name:'Access2Care',category:'Medicaid Broker',headquarters:'United States',website:'https://www.access2care.net',states:['Multiple States'],services:['Ambulatory','Wheelchair','Stretcher'],acceptingProviders:true},
    {id:'verida',name:'Verida',category:'Medicaid Broker',headquarters:'Atlanta, Georgia',website:'https://verida.com',states:['Multiple States','District of Columbia'],services:['Ambulatory','Wheelchair','Stretcher'],acceptingProviders:true},
    {id:'saferide-health',name:'SafeRide Health',category:'Health Plan',headquarters:'San Antonio, Texas',phone:'855-955-7433',website:'https://www.saferidehealth.com',states:['National'],services:['Ambulatory','Wheelchair','Rideshare'],acceptingProviders:true},
    {id:'alivi',name:'Alivi',category:'Health Plan',headquarters:'Miami, Florida',website:'https://www.alivi.com',states:['Multiple States'],services:['Ambulatory','Wheelchair'],acceptingProviders:true},
    {id:'mas',name:'Medical Answering Services',category:'Medicaid Broker',headquarters:'New York',website:'https://www.medanswering.com',states:['New York'],services:['Ambulatory','Wheelchair','Stretcher'],acceptingProviders:true},
    {id:'american-logistics',name:'American Logistics',category:'Health Plan',headquarters:'California',website:'https://americanlogistics.com',states:['Multiple States'],services:['Ambulatory','Wheelchair','Rideshare'],acceptingProviders:true},
    {id:'one-call',name:'One Call',category:'Workers Compensation',headquarters:'Jacksonville, Florida',website:'https://www.onecallcm.com',states:['National'],services:['Ambulatory','Wheelchair','Stretcher','BLS','ALS'],acceptingProviders:true},
    {id:'go-t-and-t',name:'Go Transportation & Translation',category:'Workers Compensation',headquarters:'United States',website:'https://www.gotandt.com',states:['National'],services:['Ambulatory','Wheelchair','Stretcher','BLS','ALS','Air Ambulance'],acceptingProviders:true},
    {id:'corvel',name:'CorVel Corporation',category:'Workers Compensation',headquarters:'Fort Worth, Texas',website:'https://www.corvel.com',states:['National'],services:['Medical Transportation','Case Management'],acceptingProviders:true},
    {id:'sedgwick',name:'Sedgwick',category:'Workers Compensation',headquarters:'Memphis, Tennessee',website:'https://www.sedgwick.com',states:['National'],services:['Medical Transportation','Claims Management'],acceptingProviders:false},
    {id:'enlyte',name:'Enlyte',category:'Workers Compensation',headquarters:'San Diego, California',website:'https://www.enlyte.com',states:['National'],services:['Medical Transportation','Case Management'],acceptingProviders:true},
    {id:'genex',name:'Genex Services',category:'Workers Compensation',headquarters:'Wayne, Pennsylvania',website:'https://www.genexservices.com',states:['National'],services:['Medical Transportation','Case Management'],acceptingProviders:true},
    {id:'coventry',name:'Coventry Workers Compensation Services',category:'Workers Compensation',headquarters:'United States',website:'https://www.coventrywcs.com',states:['National'],services:['Medical Transportation','Provider Networks'],acceptingProviders:true},
    {id:'mti-america',name:'MTI America',category:'Workers Compensation',headquarters:'Pompano Beach, Florida',website:'https://www.mtiamerica.com',states:['National'],services:['Ambulatory','Wheelchair','Stretcher'],acceptingProviders:true},
    {id:'procare',name:'ProCare Transportation and Language Services',category:'Workers Compensation',headquarters:'United States',website:'https://www.procaretransportation.com',states:['National'],services:['Ambulatory','Wheelchair','Translation'],acceptingProviders:true},
    {id:'roundtrip',name:'Roundtrip',category:'Hospital Transportation',headquarters:'Philadelphia, Pennsylvania',website:'https://www.roundtriphealth.com',states:['National'],services:['Ambulatory','Wheelchair','Stretcher'],acceptingProviders:true},
    {id:'ride-health',name:'Ride Health',category:'Hospital Transportation',headquarters:'New York',website:'https://www.ridehealth.com',states:['National'],services:['Ambulatory','Wheelchair','Rideshare'],acceptingProviders:true},
    {id:'uber-health',name:'Uber Health',category:'Hospital Transportation',headquarters:'San Francisco, California',website:'https://www.uberhealth.com',states:['National'],services:['Ambulatory','Rideshare'],acceptingProviders:false},
    {id:'lyft-healthcare',name:'Lyft Healthcare',category:'Hospital Transportation',headquarters:'San Francisco, California',website:'https://www.lyft.com/healthcare',states:['National'],services:['Ambulatory','Rideshare'],acceptingProviders:false},
    {id:'va',name:'U.S. Department of Veterans Affairs',category:'Government',headquarters:'Washington, DC',website:'https://www.va.gov',states:['National'],services:['Ambulatory','Wheelchair','Stretcher','BLS'],acceptingProviders:true},
   ];
   // Check if custom companies table exists; merge with defaults if so
   try{
    const tableCheck=await query("SELECT to_regclass('public.transportation_companies') AS name");
    if(tableCheck.rows[0]?.name){
     const custom=await query('SELECT * FROM transportation_companies WHERE active=true ORDER BY name');
     const customMapped=custom.rows.map(r=>({id:r.id,name:r.name,category:r.category||'Other',headquarters:r.headquarters||'',phone:r.phone||'',email:r.email||'',website:r.website||'',providerPortal:r.provider_portal||'',states:r.states||[],services:r.services||[],acceptingProviders:r.accepting_providers??true}));
     const merged=[...DEFAULT_COMPANIES,...customMapped.filter(c=>!DEFAULT_COMPANIES.find(d=>d.id===String(c.id)))];
     return json(200,merged);
    }
   }catch(e){console.warn('[COMPANIES] DB lookup failed, using defaults:',e.message);}
   return json(200,DEFAULT_COMPANIES);
  }
  // ===== SETUP/BOOTSTRAP — seed users without needing an admin login =====
  // Protected by SETUP_KEY env var. Call: POST /api/setup/seed { key: "VALUE" }
  if(p[0]==='setup'&&p[1]==='seed'&&method==='POST'){
   const b=parseBody(event);
   const setupKey=process.env.SETUP_KEY||'nexus-setup-2026';
   if(clean(b.key)!==setupKey)return json(403,{error:'Invalid setup key'});
   const TEST_USERS=[
    {email:'admin@nexusmt.com',name:'Test Administrator',role:'ADMIN',password:'NexusAdmin042!',phone:'8886395766'},
    {email:'dispatcher@nexusmt.com',name:'Test Dispatcher',role:'DISPATCHER',password:'Dispatch2026!',phone:'8886395766'},
    {email:'driver@nexusmt.com',name:'Test Driver',role:'DRIVER',password:'Driver2026!',phone:'8886395766'},
    {email:'facility@nexusmt.com',name:'Test Facility',role:'FACILITY',password:'Facility2026!',phone:'8886395766'},
    {email:'billing@nexusmt.com',name:'Test Billing',role:'BILLING',password:'Billing2026!',phone:'8886395766'},
    {email:'qa@nexusmt.com',name:'Test QA',role:'QA',password:'Quality2026!',phone:'8886395766'},
    {email:'executive@nexusmt.com',name:'Test Executive',role:'EXECUTIVE',password:'Exec2026!',phone:'8886395766'},
   ];
   const results=[];
   // organization_id is NOT NULL — get it from the existing admin
   const orgRow=await query("SELECT organization_id FROM users WHERE role='ADMIN' LIMIT 1");
   const orgId=orgRow.rows[0]?.organization_id||null;
   for(const u of TEST_USERS){
    const hash=crypto.createHash('sha256').update(u.password).digest('hex');
    const existing=await query('SELECT id FROM users WHERE lower(email)=lower($1)',[u.email]);
    if(existing.rows[0]){
    await query('UPDATE users SET display_name=$2,role=$3,password_hash=$4,phone=$5,active=true,updated_at=now() WHERE id=$1',[existing.rows[0].id,u.name,u.role,hash,u.phone||null]);
     results.push({email:u.email,role:u.role,action:'updated'});
    }else if(orgId){
    await query('INSERT INTO users(id,email,display_name,role,password_hash,phone,active,organization_id,identity_subject,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,true,$7,$8,now(),now())',[crypto.randomUUID(),u.email.toLowerCase(),u.name,u.role,hash,u.phone||null,orgId,crypto.randomUUID()]);
     results.push({email:u.email,role:u.role,action:'created'});
    }else{
    await query('INSERT INTO users(id,email,display_name,role,password_hash,phone,active,identity_subject,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,true,$7,now(),now())',[crypto.randomUUID(),u.email.toLowerCase(),u.name,u.role,hash,u.phone||null,crypto.randomUUID()]);
     results.push({email:u.email,role:u.role,action:'created'});
    }
   }
   return json(200,{ok:true,seeded:results.length,results,
    credentials:TEST_USERS.map(u=>({email:u.email,password:u.password,role:u.role}))
   });
  }
  // ===== AVAILABILITY CHECKING ==========
  if(p.join('/')==='availability/check'&&method==='POST'){
   const b=parseBody(event);required(b,['tripDate','tripTime','service']);
   const tripDate=clean(b.tripDate);
    const tripTimeRaw=clean(b.tripTime);
    const tripTime=/^\d{2}:\d{2}/.test(tripTimeRaw)?tripTimeRaw.slice(0,5):'08:00';
   const service=clean(b.service);
    const weekday=new Date(`${tripDate}T12:00:00`).getDay()||7;
   // Check driver availability for this date/time
    const driverAvailabilitySql=buildDriverAvailabilitySql();
    const drivers=await query(driverAvailabilitySql,[weekday,tripTime,tripDate]);
    const driverCount=Number(drivers.rows[0]?.driver_count ?? drivers.rows[0]?.available ?? 0);
   // Check fleet vehicle availability for this service
   const vehicles=await query(`
    SELECT COUNT(*) as available FROM vehicles
    WHERE active=true AND status='AVAILABLE'
    AND (metadata->>'availability_24_7'='true' OR metadata->'service_hours' @> $1::jsonb)
   `,[JSON.stringify({service})]);
   const vehicleCount=Number(vehicles.rows[0]?.available||0);
   const available=driverCount>0&&vehicleCount>0;
   return json(200,{
    available,
    drivers:{available:driverCount,total:10,status:driverCount>2?'HIGH':driverCount>0?'LOW':'NONE'},
    vehicles:{available:vehicleCount,total:4,status:vehicleCount>2?'HIGH':vehicleCount>0?'LOW':'NONE'},
    recommendation:available?'AUTO_CONFIRM':'DISPATCH_REVIEW',
    action:available?'AUTOMATIC':'MANUAL',
    checkedAt:new Date().toISOString()
   });
  }
  if(p[0]==='admin'&&p[1]==='brokers'&&p[2]&&p[3]==='dashboard'&&method==='GET'){
   await requireUser(bearer(event),['ADMIN','EXECUTIVE','BILLING']);
   const brokerId=Number(p[2]);
   const broker=await query('SELECT * FROM brokers WHERE id=$1',[brokerId]);
   if(!broker.rows[0])return json(404,{error:'Broker not found'});
   const thisYear=new Date().getFullYear();
   const thisMonth=new Date().getMonth();
   const periodStart=new Date(thisYear,thisMonth,1).toISOString().split('T')[0];
   const periodEnd=new Date(thisYear,thisMonth+1,0).toISOString().split('T')[0];
   const volume=await query('SELECT COUNT(*) as rides, SUM(CASE WHEN broker_quoted_rate>0 THEN broker_quoted_rate ELSE 0 END) as revenue FROM broker_requests WHERE broker_id=$1 AND trip_date>=$2 AND trip_date<=$3 AND request_status=$4',[brokerId,periodStart,periodEnd,'AUTO_CONFIRMED']);
   const invoices=await query('SELECT * FROM broker_invoices WHERE broker_id=$1 ORDER BY period_start DESC LIMIT 12',[brokerId]);
   return json(200,{broker:broker.rows[0],currentPeriod:{start:periodStart,end:periodEnd,rides:Number(volume.rows[0]?.rides||0),revenue:Number(volume.rows[0]?.revenue||0)},recentInvoices:invoices.rows});
  }
  if(p[0]==='admin'&&p[1]==='brokers'&&p[2]&&p[3]==='export'&&method==='GET'){
   await requireUser(bearer(event),['ADMIN','EXECUTIVE','BILLING']);
   const brokerId=Number(p[2]);
   const r=await query('SELECT * FROM broker_requests WHERE broker_id=$1 ORDER BY created_at DESC',[brokerId]);
   const csv='booking_reference,service,pickup,destination,date,time,broker_rate,platform_rate,delta,status\n'+r.rows.map(row=>`${row.booking_reference||'N/A'},${row.service},"${row.pickup}","${row.destination}",${row.trip_date},${row.trip_time},${row.broker_quoted_rate},${row.platform_calculated_rate},${row.rate_delta},${row.request_status}`).join('\n');
   return {statusCode:200,headers:{'Content-Type':'text/csv','Content-Disposition':'attachment; filename=broker-export.csv'},body:csv};
  }
  if(p[0]==='ready'&&method==='GET'){const r=await query("SELECT version FROM schema_migrations WHERE version IN ('040.001','041.001','042.001','044.001','045.001','046.001') ORDER BY version");return json(r.rowCount===6?200:503,{ready:r.rowCount===6,migrations:r.rows.map(x=>x.version)})}
  return json(404,{error:'Route not found'});
 }catch(err){if(isDuplicateTrip(err))return json(409,duplicateTripResponse);console.error(err);return json(err.statusCode||500,{error:err.statusCode?err.message:'Internal server error',requestId:crypto.randomUUID()})}
}
function mapBooking(b){
 const submittedAppointmentTime=getSubmittedAppointmentTime(b);
 const checkInTime=getCheckInTime(b);
 const linkedAppointmentTime=submittedAppointmentTime||normalizeOptionalTripTime(b.trip_time||b.time||'');
 const effectiveSubmittedAppointment=submittedAppointmentTime||linkedAppointmentTime||null;
 return {
  id:b.reference,
  reference:b.reference,
  createdAt:b.created_at||null,
  name:b.name,
  phone:b.phone,
  email:b.email,
  alternatePhone:b.alternate_phone,
  alternateEmail:b.alternate_email,
  service:normalizeBariatricService(b.service),
  pickupLocation:b.pickup_location||b.pickupLocation||null,
  pickup:b.pickup,
  destination:b.destination,
  flightInfo:b.flight_info||b.flightInfo||null,
  destinationLocation:b.dropoff_location||b.destinationLocation||null,
  pickupLat:b.pickup_lat!=null?Number(b.pickup_lat):b.pickupLat!=null?Number(b.pickupLat):null,
  pickupLng:b.pickup_lng!=null?Number(b.pickup_lng):b.pickupLng!=null?Number(b.pickupLng):null,
  destinationLat:b.destination_lat!=null?Number(b.destination_lat):b.destinationLat!=null?Number(b.destinationLat):null,
  destinationLng:b.destination_lng!=null?Number(b.destination_lng):b.destinationLng!=null?Number(b.destinationLng):null,
  date:b.trip_date||b.date,
  time:String(b.trip_time||b.time||'').slice(0,5),
  pickupTime:normalizeOptionalTripTime(b.pickup_time||b.pickupTime||b.pickupTimeEstimate||'')||null,
  appointmentTime:linkedAppointmentTime,
  submittedAppointmentTime:effectiveSubmittedAppointment,
  checkInTime:checkInTime||null,
  appointmentMissing:!effectiveSubmittedAppointment,
  status:statusLabel(b.status),
  statusLabel:statusLabel(b.status).replaceAll('-',' ').replace(/\b\w/g,c=>c.toUpperCase()),
  driver:b.driver_name,
  driverName:b.driver_name,
  driverScopeId:b.driver_scope_id||null,
  vehicle:b.vehicle_unit,
  vehicleUnit:b.vehicle_unit,
  facilityId:b.facility_id,
  distanceMiles:b.distance_miles!=null?Number(b.distance_miles):b.distanceMiles!=null?Number(b.distanceMiles):null,
  routeFareInputs:b.route_fare_inputs||b.routeFareInputs||null,
  appointmentDate:b.appointment_date||b.appointmentDate||null,
  timingPlan:b.timing_plan||b.timingPlan||null,
  mockWorkflow:b.timing_plan?.mockDriverWorkflow||b.timingPlan?.mockDriverWorkflow||b.mockWorkflow||null,
  patientReadyAt:b.timing_plan?.patientReadyAt||b.patientReadyAt||null,
  duplicateOf:b.duplicate_of||b.duplicateOf||null,
  estimatedDuration:b.estimated_duration,
  estimatedFare:b.estimated_fare?Number(b.estimated_fare):null,
  promotionCode:b.promotion_code||null,
  fareBeforePromotion:b.fare_before_promotion!=null?Number(b.fare_before_promotion):null,
  promotionDiscount:b.promotion_discount?Number(b.promotion_discount):0,
  paymentStatus:b.payment_status||'UNPAID',
  payerType:b.payer_type||'SELF_PAY',
  rateSet:NexusFare.resolveRateSet(b),
  rateSetOverride:(b.rate_set==='gov'||b.rate_set==='standard')?b.rate_set:null,
  tripType:b.trip_type||'ONE_WAY',
  returnTripDate:b.return_trip_date||null,
  returnTripTime:b.return_trip_time?String(b.return_trip_time).slice(0,5):null,
  recurrenceDays:Array.isArray(b.recurrence_days)?b.recurrence_days:[],
  recurrenceEndDate:b.recurrence_end_date||null,
  coverageStatus:b.coverage_status||null,
  coverageMessage:b.coverage_message||null,
  requiresDeposit:Boolean(b.requires_deposit),
  bookingSource:b.booking_source||'CUSTOMER',
  submitterEntity:b.submitter_entity||null,
  brokerCompanyName:b.broker_company_name||null,
  brokerQuotedRate:b.broker_quoted_rate!=null?Number(b.broker_quoted_rate):null,
  brokerAcceptedRate:b.broker_accepted_rate!=null?Number(b.broker_accepted_rate):null,
  depositAmount:b.deposit_amount?Number(b.deposit_amount):null,
  balanceDue:b.balance_due?Number(b.balance_due):null,
  depositPaidAt:b.deposit_paid_at||null,
  paidInFullAt:b.paid_in_full_at||null,
  cancellationFeeAmount:b.cancellation_fee_amount?Number(b.cancellation_fee_amount):0,
  cancellationFeeApplied:Boolean(b.cancellation_fee_applied),
  cancellationRuleSnapshot:b.cancellation_rule_snapshot||null,
  lastUpdatedBy:b.last_updated_by,
  lastUpdatedAt:b.last_updated_at,
  notes:b.notes||null,
 };
  const mappedBooking=mapBooking(r.rows[0]);
  if(intakeRow&&mappedBooking.brokerQuotedRate==null&&intakeRow.broker_quoted_rate!=null){
   mappedBooking.brokerQuotedRate=Number(intakeRow.broker_quoted_rate);
  }
  return json(200,{booking:mappedBooking,intakeAudit});
}

async function mapPatientBooking(value){
 const booking=value&&value.reference&&value.statusLabel?{...value}:mapBooking(value||{});
 const demo=LivecareDemo.project(booking);if(demo)return demo;
 booking.driverLocationVisible=false;
 if(!canPatientSeeDriverLocation(booking))return booking;
 const position=await query(`SELECT latitude,longitude,heading,speed_mph,recorded_at FROM gps_positions
  WHERE booking_reference=$1 AND recorded_at>=now()-interval '15 minutes' ORDER BY recorded_at DESC LIMIT 1`,[booking.reference]).catch(()=>({rows:[]}));
 const row=position.rows[0];if(!row)return booking;
 const miles=distanceMiles(row.latitude,row.longitude,booking.pickupLat,booking.pickupLng);
 booking.driverLocationVisible=true;
 booking.driverLocation={latitude:Number(row.latitude),longitude:Number(row.longitude),heading:row.heading==null?null:Number(row.heading),recordedAt:row.recorded_at,distanceToPickupMiles:miles==null?null:Number(miles.toFixed(1))};
 return booking;
}

function mapParseSourceLabel(method){
 const key=String(method||'').toUpperCase();
 if(key==='EMAIL_ATTACHMENT') return 'ATTACHMENT_PARSED';
 if(key==='EMAIL_SUBJECT_FALLBACK') return 'SUBJECT_FALLBACK';
 return null;
}

async function mapBookingsWithIntakeAudit(rows){
 let mapped=(Array.isArray(rows)?rows:[]).filter(row=>!row.duplicate_of&&!row.duplicateOf).map(mapBooking);
 const references=[...new Set(mapped.map((b)=>clean(b.reference)).filter(Boolean))];
 if(!references.length) return mapped;

 const intakeRows=await query(
  `SELECT DISTINCT ON (booking_reference)
    booking_reference,
    submission_method,
    source_received_at,
    source_message_id,
    parse_source_method,
    broker_quoted_rate,
    parsed_payload
   FROM broker_requests
   WHERE booking_reference = ANY($1::text[])
   ORDER BY booking_reference, created_at DESC`,
  [references]
 ).catch(()=>({rows:[]}));

 const attachmentCounts=await query(
  `SELECT booking_reference, COUNT(*)::int AS count
   FROM booking_attachments
   WHERE booking_reference = ANY($1::text[])
   GROUP BY booking_reference`,
  [references]
 ).catch(()=>({rows:[]}));

 const intakeByRef=new Map((intakeRows.rows||[]).map((row)=>[String(row.booking_reference),row]));
 const attachmentByRef=new Map((attachmentCounts.rows||[]).map((row)=>[String(row.booking_reference),Number(row.count||0)]));
 const estimateSettings=await readPlatformSettings();
 mapped=await RouteFares.hydrate(mapped,estimateSettings,query);
 mapped=await TripTiming.hydrate(mapped,estimateSettings,query);

 return mapped.map((booking)=>{
  const intake=intakeByRef.get(String(booking.reference||''))||null;
  const method=intake?.submission_method||null;
  const parsedPayload=intake?.parsed_payload&&typeof intake.parsed_payload==='object'?intake.parsed_payload:{};
    const intakePickupTime=normalizeOptionalTripTime(parsedPayload?.pickup_time||'')||null;
  const parseDiagnostics=parsedPayload?.parse_diagnostics&&typeof parsedPayload.parse_diagnostics==='object'?parsedPayload.parse_diagnostics:{};
  const intakeBrokerQuotedRate=intake?.broker_quoted_rate!=null?Number(intake.broker_quoted_rate):null;
  return withCurrentEstimate({
   ...booking,
   intakePayload:parsedPayload,
     pickupTime:booking.pickupTime||intakePickupTime,
   brokerQuotedRate:booking.brokerQuotedRate==null&&intakeBrokerQuotedRate!=null?intakeBrokerQuotedRate:booking.brokerQuotedRate,
   intakeSubmissionMethod:method,
   intakeParseSource:mapParseSourceLabel(method),
   intakeParseMethod:intake?.parse_source_method||null,
   sourceAttachmentCount:attachmentByRef.get(String(booking.reference||''))||0,
   sourceReceivedAt:intake?.source_received_at||null,
   sourceMessageId:intake?.source_message_id||null,
   intakeParseFailureReason:clean(parseDiagnostics.parse_failure_reason||'',240)||null,
   intakeParseDiagnostics:parseDiagnostics,
   intakeParseAttachmentSummary:parseDiagnostics?.attachment_summary||null
  },estimateSettings);
 });
}

function withCurrentEstimate(booking,settings){
 booking=RouteFares.currentBooking(booking,settings);
 const {intakePayload,...publicBooking}=booking;
 const schedule=NexusFare.resolveTripSchedule(booking);
 try{
  const fare=NexusFare.calculateEstimate(booking,settings);
  const timingPlan=fare.timingPlan||booking.timingPlan;
  const timingPrediction=NexusTripTiming.predict(timingPlan,booking.timingMilestones||[]);
  const {timingContext,...safeBooking}=publicBooking;
  const keys=[booking.pickup,...String(booking.destination||'').split(/\s*→\s*/)].map(NexusTripTiming.addressKey);
  const selectedContext={locations:Object.fromEntries(keys.filter(k=>timingContext?.locations?.[k]).map(k=>[k,timingContext.locations[k]]))};
  return {...safeBooking,...schedule,ourEstimate:fare.discountedTotal,fareCalculation:fare,timingPlan,timingPrediction,timingContext:TripTiming.publicContext(selectedContext)};
 }catch{
  const {timingContext,...fallbackBooking}=publicBooking;
  return {...fallbackBooking,ourEstimate:booking.estimatedFare??0};
 }
}

exports.handler=handler;
exports.sendBrokerRequestConfirmation=sendBrokerRequestConfirmation;
exports.sendBrokerRequestDispatchNotifications=sendBrokerRequestDispatchNotifications;
exports.buildBookingTeamsMessage=buildBookingTeamsMessage;
exports.sendBookingTeamsAlert=sendBookingTeamsAlert;
exports.notifyAssignedDriver=notifyAssignedDriver;
exports.notifyBooking=notifyBooking;
exports.notifyPatientTripCompleted=notifyPatientTripCompleted;
