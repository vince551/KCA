export async function issueStakeholderDeadlineReminders(pool) {
 const due=await pool.query(`SELECT sa.id,sa.stakeholder_id,sa.due_at,r.resolution_number,m.title AS motion_title,latest.status AS latest_status,CASE WHEN sa.due_at<now() THEN 'overdue' WHEN sa.due_at::date=current_date THEN 'due_today' WHEN sa.due_at<=now()+interval '3 days' THEN 'due_soon' END AS reminder_stage FROM stakeholder_assignments sa JOIN resolutions r ON r.id=sa.resolution_id JOIN motions m ON m.id=r.motion_id LEFT JOIN LATERAL (SELECT status FROM stakeholder_updates WHERE assignment_id=sa.id ORDER BY created_at DESC LIMIT 1) latest ON true WHERE sa.revoked_at IS NULL AND COALESCE(latest.status,'received')<>'done' AND sa.due_at<=now()+interval '3 days'`);
 let created=0;
 for(const item of due.rows){
  if(!item.reminder_stage)continue;
  const title=item.reminder_stage==='overdue'?'Resolution action overdue':item.reminder_stage==='due_today'?'Resolution action due today':'Resolution action due soon';
  const message=item.reminder_stage==='overdue'?item.resolution_number+' ('+item.motion_title+') is overdue. Submit a progress update or explain the delay.':item.reminder_stage==='due_today'?item.resolution_number+' ('+item.motion_title+') is due today. Please submit your latest progress.':item.resolution_number+' ('+item.motion_title+') is due within three days. Please review the action and update its progress.';
  const result=await pool.query(`INSERT INTO user_notifications(user_id,category,title,message,href) SELECT recipients.user_id,'stakeholder_deadline',$1,$2,'Stakeholder Response' FROM (SELECT $3::uuid AS user_id UNION SELECT id FROM users WHERE role='clerk' AND status='active' AND $4='overdue') recipients WHERE NOT EXISTS(SELECT 1 FROM user_notifications n WHERE n.user_id=recipients.user_id AND n.category='stakeholder_deadline' AND n.href='Stakeholder Response' AND n.title=$1 AND n.created_at::date=current_date)`,[title,message,item.stakeholder_id,item.reminder_stage]);
  created+=result.rowCount||0;
 }
 return {dueAssignments:due.rows.length,notificationsCreated:created};
}
