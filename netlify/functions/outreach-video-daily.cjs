const {query}=require('./_shared/db.cjs');
const {createAutomation}=require('./_shared/outreach-automation.cjs');
const {BOOSTED_VIDEO_BROADCAST}=require('./_shared/outreach-content.cjs');
const videoAudience=require('../../data/boosted-video-outreach-audience.json');
const automation=createAutomation({query,campaignDef:BOOSTED_VIDEO_BROADCAST,recipients:videoAudience.recipients});
exports.handler=async()=>{
 try{return {statusCode:200,body:JSON.stringify(await automation.run())};}
 catch(error){console.error('[OUTREACH_VIDEO] Database operation failed');return {statusCode:500,body:JSON.stringify({error:'Outreach video broadcast could not complete. Check the campaign dashboard.'})};}
};
