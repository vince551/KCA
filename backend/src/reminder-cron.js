import "dotenv/config";
const apiUrlRaw=process.env.API_URL||"";
const apiUrl=apiUrlRaw.endsWith("/")?apiUrlRaw.slice(0,-1):apiUrlRaw;
const secret=process.env.CRON_SECRET||"";
if(!apiUrl||!secret){process.stderr.write("API_URL and CRON_SECRET are required.\n");process.exit(1);}
const response=await fetch(apiUrl+"/internal/cron/stakeholder-reminders",{method:"POST",headers:{authorization:"Bearer "+secret,"content-type":"application/json"},body:"{}",signal:AbortSignal.timeout(30000)});
const result=await response.json().catch(()=>({}));
if(!response.ok){process.stderr.write("Reminder sweep failed: "+(result.error||response.status)+"\n");process.exit(1);}
process.stdout.write(JSON.stringify(result)+"\n");
