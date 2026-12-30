'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

async function studyFixture() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE gewu_cloud_schedule_reader;
    CREATE SCHEMA business;
    GRANT USAGE ON SCHEMA business TO gewu_cloud_schedule_reader;
    CREATE TABLE business.students (tenant_id text,id text,legacy_deleted bool DEFAULT false);
    CREATE TABLE business.questions (tenant_id text,id text,subject text,exam_year text,grade text,semester text,status text DEFAULT 'published',deleted bool DEFAULT false,UNIQUE(tenant_id,id));
    CREATE TABLE business.question_contents (tenant_id text,question_id text,stem text,options_json jsonb DEFAULT '[]',
      rich_content_json jsonb,answer text,explanation text,updated_at timestamptz DEFAULT now(),deleted bool DEFAULT false);
    CREATE TABLE business.schedules (tenant_id text,id text,course_id text,start_at timestamptz,end_at timestamptz,
      room_display_snapshot text,status text,legacy_deleted bool DEFAULT false);
    CREATE TABLE business.courses (tenant_id text,id text,display_name text);
    GRANT SELECT ON ALL TABLES IN SCHEMA business TO gewu_cloud_schedule_reader;
    GRANT UPDATE ON business.questions,business.question_contents TO gewu_cloud_schedule_reader;
    INSERT INTO business.students(tenant_id,id) VALUES ('t','s1'),('t','s2'),('other','s3');
    INSERT INTO business.questions(tenant_id,id,subject) VALUES ('t','q1','物理'),('t','q2','物理'),('other','q3','物理');
    INSERT INTO business.question_contents(tenant_id,question_id,stem,options_json,answer) VALUES
      ('t','q1','小球在斜面上下滑','["摩擦力","支持力"]','摩擦力'),
      ('t','q2','斜面上的小球匀速运动','[]','平衡'),
      ('other','q3','小球斜面','[]','保密');
    INSERT INTO business.courses VALUES ('t','c','物理课');
    INSERT INTO business.schedules VALUES ('t','lesson','c','2026-12-26 09:00+08','2026-12-26 10:00+08','实验室','scheduled',false);
  `);
  await db.exec(fs.readFileSync(path.join(__dirname,'../sql/20261226-study-portal.sql'),'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname,'../sql/20261226-study-video-lan.sql'),'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname,'../sql/20261230-study-lecture-placements.sql'),'utf8'));
  await db.exec('SET ROLE gewu_cloud_schedule_reader');
  const owner = {login:'13900000000',accountId:'teacher',active:async()=>true,verify:async pwd=>pwd==='demo-only-owner'};
  const query=(sql,args)=>db.query(sql,args);
  const questionAuthority=require('./questionAuthorityService').createQuestionAuthorityService({
    query,transaction:fn=>db.transaction(tx=>fn((sql,args)=>tx.query(sql,args))),
  });
  return { db, options:{ query,questionAuthority, tenantId:'t', owner,
    desktopContext:async ()=>({accountId:'teacher',roles:['super_admin']}) } };
}
module.exports = {studyFixture};
