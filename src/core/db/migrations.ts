import { stmt, type Database } from './port.ts';
export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly up: readonly string[];
  readonly down: readonly string[];
}
/** Append only. Never edit an applied migration. DDL uses SQLite/D1 portable SQL. */
export const migrations: readonly Migration[] = [{
  version: 1, name: 'season-and-authority',
  up: [
    `CREATE TABLE season (
      id TEXT PRIMARY KEY NOT NULL, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN('DRAFT','ACTIVE','ARCHIVED')),
      timezone TEXT NOT NULL, event_day1 TEXT, event_day2 TEXT, age_ref_date TEXT,
      created_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0)
    ) STRICT`,
    `CREATE TABLE category (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id),
      code TEXT NOT NULL CHECK(code IN('SCHOOL','UNI')), label TEXT NOT NULL,
      min_roster INTEGER NOT NULL CHECK(min_roster>0),
      max_roster INTEGER NOT NULL CHECK(max_roster>=min_roster),
      max_round_score INTEGER NOT NULL CHECK(max_round_score>0),
      age_rule TEXT NOT NULL, grade_rule TEXT NOT NULL,
      created_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
      UNIQUE(season_id,code), UNIQUE(season_id,id)
    ) STRICT`,
    `CREATE TABLE rule_version (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id),
      version TEXT NOT NULL, source_digest TEXT NOT NULL, config_json TEXT NOT NULL CHECK(json_valid(config_json)),
      approval_status TEXT NOT NULL CHECK(approval_status IN('DRAFT','APPROVED','RETIRED')),
      approved_by TEXT, approved_at TEXT, created_at TEXT NOT NULL,
      UNIQUE(season_id,version), UNIQUE(season_id,id),
      CHECK(approval_status<>'APPROVED' OR (approved_at IS NOT NULL AND approved_by IS NOT NULL))
    ) STRICT`,
    `CREATE TABLE authority_epoch (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id),
      epoch_no INTEGER NOT NULL CHECK(epoch_no>0), authority TEXT NOT NULL CHECK(authority IN('LOCAL','CLOUD')),
      state TEXT NOT NULL CHECK(state IN('ACTIVE','CLOSED')), started_at TEXT NOT NULL, ended_at TEXT,
      manifest_digest TEXT, UNIQUE(season_id,epoch_no), UNIQUE(season_id,id),
      CHECK((state='ACTIVE' AND ended_at IS NULL) OR (state='CLOSED' AND ended_at IS NOT NULL))
    ) STRICT`,
    `CREATE UNIQUE INDEX one_active_authority ON authority_epoch(season_id) WHERE state='ACTIVE'`,
    `CREATE TABLE season_current_rule (
      season_id TEXT PRIMARY KEY NOT NULL REFERENCES season(id), rule_version_id TEXT NOT NULL,
      FOREIGN KEY(season_id,rule_version_id) REFERENCES rule_version(season_id,id)
    ) STRICT`
  ],
  down: ['DROP TABLE season_current_rule','DROP TABLE authority_epoch','DROP TABLE rule_version','DROP TABLE category','DROP TABLE season']
},{
  version: 2, name: 'local-auth-and-sessions',
  up: [
    `CREATE TABLE user_account (
      id TEXT PRIMARY KEY NOT NULL, login TEXT NOT NULL UNIQUE, password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL, password_iterations INTEGER NOT NULL CHECK(password_iterations>=600000),
      state TEXT NOT NULL CHECK(state IN('ACTIVE','DISABLED')),
      created_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0)
    ) STRICT`,
    `CREATE TABLE session (
      id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL REFERENCES user_account(id),
      token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT,
      CHECK(expires_at>created_at)
    ) STRICT`,
    `CREATE INDEX session_user ON session(user_id,expires_at)`,
    `CREATE TABLE login_throttle (
      login_key TEXT PRIMARY KEY NOT NULL, window_start INTEGER NOT NULL, attempts INTEGER NOT NULL CHECK(attempts>0)
    ) STRICT`
  ],
  down: ['DROP TABLE login_throttle','DROP TABLE session','DROP TABLE user_account']
},{
  version: 3, name: 'scoped-role-grants-and-audit',
  up: [
    `CREATE TABLE scoped_task (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN('REGISTRATION','FINANCE','SCHEDULE','INSPECTION','ROBOTICS','STATION','RESEARCH','SOCIAL','APPEAL','PAPER','RESULTS','PUBLICATION','VOLUNTEER','TEAM')),
      state TEXT NOT NULL CHECK(state IN('ACTIVE','CLOSED','REVOKED')),
      assigned_user_id TEXT REFERENCES user_account(id), created_at TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
      FOREIGN KEY(season_id,category_id) REFERENCES category(season_id,id),
      UNIQUE(season_id,category_id,id)
    ) STRICT`,
    `CREATE INDEX scoped_task_assignee ON scoped_task(assigned_user_id,season_id,state)`,
    `CREATE TABLE role_assignment (
      id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL REFERENCES user_account(id),
      role_code TEXT NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT, task_id TEXT,
      state TEXT NOT NULL CHECK(state IN('ACTIVE','REVOKED')), valid_until TEXT,
      created_at TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES user_account(id),
      CHECK(task_id IS NULL OR category_id IS NOT NULL),
      FOREIGN KEY(season_id,category_id) REFERENCES category(season_id,id),
      FOREIGN KEY(season_id,category_id,task_id) REFERENCES scoped_task(season_id,category_id,id)
    ) STRICT`,
    `CREATE UNIQUE INDEX one_active_role_scope ON role_assignment(user_id,role_code,season_id,coalesce(category_id,''),coalesce(task_id,'')) WHERE state='ACTIVE'`,
    `CREATE INDEX role_user_season ON role_assignment(user_id,season_id,state)`,
    `CREATE TABLE audit_event (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), epoch_id TEXT NOT NULL,
      actor_id TEXT NOT NULL REFERENCES user_account(id), action TEXT NOT NULL, target_kind TEXT NOT NULL, target_id TEXT NOT NULL,
      prior_revision INTEGER, new_revision INTEGER, reason_code TEXT NOT NULL, at TEXT NOT NULL,
      integrity_digest TEXT NOT NULL,
      FOREIGN KEY(season_id,epoch_id) REFERENCES authority_epoch(season_id,id)
    ) STRICT`,
    `CREATE INDEX audit_target ON audit_event(season_id,target_kind,target_id,at)`,
    `CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_event BEGIN SELECT RAISE(ABORT,'AUDIT_APPEND_ONLY'); END`,
    `CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_event BEGIN SELECT RAISE(ABORT,'AUDIT_APPEND_ONLY'); END`
  ],
  down: ['DROP TABLE audit_event','DROP TABLE role_assignment','DROP TABLE scoped_task']
},{
  version: 4, name: 'versioned-season-configuration',
  up: [
    `CREATE TABLE competition (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id),
      type TEXT NOT NULL CHECK(type IN('ROBOTICS','RESEARCH','SOCIAL','ENGINEERING','SKILLS')),
      weight_bp INTEGER NOT NULL CHECK(weight_bp BETWEEN 0 AND 10000), eligibility_flag INTEGER NOT NULL CHECK(eligibility_flag IN(0,1)),
      created_at TEXT NOT NULL, UNIQUE(season_id,type), UNIQUE(season_id,id)
    ) STRICT`,
    `CREATE TABLE milestone (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT,
      kind TEXT NOT NULL, at_utc TEXT, day_relative TEXT, rule_version_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY(season_id,category_id) REFERENCES category(season_id,id),
      FOREIGN KEY(season_id,rule_version_id) REFERENCES rule_version(season_id,id)
    ) STRICT`,
    `CREATE UNIQUE INDEX milestone_scope ON milestone(season_id,coalesce(category_id,''),kind,rule_version_id)`,
    `CREATE TRIGGER approved_rule_immutable BEFORE UPDATE ON rule_version
      WHEN OLD.approval_status IN('APPROVED','RETIRED')
      BEGIN SELECT RAISE(ABORT,'RULE_IMMUTABLE'); END`,
    `CREATE TRIGGER approved_rule_no_delete BEFORE DELETE ON rule_version
      WHEN OLD.approval_status IN('APPROVED','RETIRED')
      BEGIN SELECT RAISE(ABORT,'RULE_IMMUTABLE'); END`,
    `CREATE TRIGGER current_rule_insert BEFORE INSERT ON season_current_rule
      WHEN NOT EXISTS(SELECT 1 FROM rule_version r WHERE r.id=NEW.rule_version_id AND r.season_id=NEW.season_id AND r.approval_status='APPROVED')
      BEGIN SELECT RAISE(ABORT,'RULE_NOT_APPROVED'); END`,
    `CREATE TRIGGER current_rule_update BEFORE UPDATE ON season_current_rule
      WHEN NOT EXISTS(SELECT 1 FROM rule_version r WHERE r.id=NEW.rule_version_id AND r.season_id=NEW.season_id AND r.approval_status='APPROVED')
      BEGIN SELECT RAISE(ABORT,'RULE_NOT_APPROVED'); END`
  ],
  down: ['DROP TRIGGER current_rule_update','DROP TRIGGER current_rule_insert','DROP TRIGGER approved_rule_no_delete','DROP TRIGGER approved_rule_immutable','DROP TABLE milestone','DROP TABLE competition']
},{
  version: 5, name: 'registration-form-one',
  up:[
    `CREATE TABLE team (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL,
      team_code TEXT NOT NULL, initial_name TEXT NOT NULL, final_name TEXT, match_key TEXT NOT NULL,
      expected_size INTEGER NOT NULL CHECK(expected_size>0),
      registration_status TEXT NOT NULL CHECK(registration_status IN('CANDIDATE','REVIEW','ACCEPTED','REJECTED','WITHDRAWN')),
      roster_status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(roster_status IN('DRAFT','SUBMITTED','REVIEW','ACCEPTED','LOCKED')),
      created_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
      FOREIGN KEY(season_id,category_id) REFERENCES category(season_id,id),
      UNIQUE(season_id,team_code), UNIQUE(season_id,id)
    ) STRICT`,
    `CREATE INDEX team_candidate_match ON team(season_id,category_id,match_key)`,
    `CREATE TABLE import_run (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), source_key TEXT NOT NULL,
      source_kind TEXT NOT NULL CHECK(source_kind IN('FORM1','FORM2')), schema_digest TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN('COMMITTED','REVIEW')), row_count INTEGER NOT NULL CHECK(row_count>=0),
      created_at TEXT NOT NULL
    ) STRICT`,
    `CREATE TABLE registration_response (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), run_id TEXT NOT NULL REFERENCES import_run(id),
      source_key TEXT NOT NULL, source_kind TEXT NOT NULL CHECK(source_kind IN('FORM1','FORM2')), identity_key TEXT NOT NULL,
      fingerprint TEXT NOT NULL, category_code TEXT, team_id TEXT, encrypted_payload TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN('CANDIDATE','REVIEW')), created_at TEXT NOT NULL,
      FOREIGN KEY(season_id,team_id) REFERENCES team(season_id,id),
      UNIQUE(season_id,source_key,source_kind,identity_key)
    ) STRICT`,
    `CREATE TABLE import_conflict (
      id TEXT PRIMARY KEY NOT NULL, run_id TEXT NOT NULL REFERENCES import_run(id),
      identity_key TEXT NOT NULL, reason_code TEXT NOT NULL, proposal_fingerprint TEXT, encrypted_proposal TEXT,
      state TEXT NOT NULL CHECK(state IN('REVIEW','RESOLVED')), created_at TEXT NOT NULL
    ) STRICT`,
  ],
  down:['DROP TABLE import_conflict','DROP TABLE registration_response','DROP TABLE import_run','DROP TABLE team']
},{
  version: 6, name: 'registration-roster-staging',
  up:[
    `CREATE TABLE roster_submission (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), team_id TEXT NOT NULL,
      response_id TEXT NOT NULL UNIQUE REFERENCES registration_response(id), declared_count INTEGER NOT NULL CHECK(declared_count>0),
      state TEXT NOT NULL CHECK(state IN('SUBMITTED','REVIEW','SUPERSEDED','ACCEPTED')),
      created_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
      FOREIGN KEY(season_id,team_id) REFERENCES team(season_id,id)
    ) STRICT`,
    `CREATE UNIQUE INDEX one_current_roster_submission ON roster_submission(season_id,team_id) WHERE state IN('SUBMITTED','REVIEW','ACCEPTED')`
  ],
  down:['DROP TABLE roster_submission']
},{
  version: 7, name: 'roster-eligibility-and-controlled-changes',
  up:[
    `CREATE TABLE roster_review (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), team_id TEXT NOT NULL,
      submission_id TEXT NOT NULL REFERENCES roster_submission(id), revision INTEGER NOT NULL CHECK(revision>0),
      decision TEXT NOT NULL CHECK(decision IN('REVIEW_REQUIRED','INELIGIBLE','ELIGIBLE','LOCKED')),
      reason_codes TEXT NOT NULL CHECK(json_valid(reason_codes)), reviewer_id TEXT NOT NULL REFERENCES user_account(id),
      rule_version_id TEXT NOT NULL, created_at TEXT NOT NULL,
      FOREIGN KEY(season_id,team_id) REFERENCES team(season_id,id),
      FOREIGN KEY(season_id,rule_version_id) REFERENCES rule_version(season_id,id),
      UNIQUE(submission_id,revision)
    ) STRICT`,
    `CREATE TABLE roster_member (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), team_id TEXT NOT NULL,
      review_id TEXT NOT NULL REFERENCES roster_review(id), ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 1 AND 6),
      encrypted_member TEXT NOT NULL, created_at TEXT NOT NULL,
      FOREIGN KEY(season_id,team_id) REFERENCES team(season_id,id), UNIQUE(review_id,ordinal)
    ) STRICT`,
    `CREATE TABLE supervisor_assignment (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), team_id TEXT NOT NULL,
      review_id TEXT NOT NULL REFERENCES roster_review(id), encrypted_supervisor TEXT NOT NULL, created_at TEXT NOT NULL,
      FOREIGN KEY(season_id,team_id) REFERENCES team(season_id,id), UNIQUE(review_id)
    ) STRICT`,
    `CREATE TABLE change_request (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), team_id TEXT NOT NULL,
      from_revision INTEGER NOT NULL CHECK(from_revision>0), kind TEXT NOT NULL CHECK(kind IN('ROSTER','SUPERVISOR','NAME')),
      encrypted_proposal TEXT NOT NULL, reason_code TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN('PENDING','APPROVED','REJECTED')),
      requested_by TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL,
      FOREIGN KEY(season_id,team_id) REFERENCES team(season_id,id)
    ) STRICT`,
    `CREATE TABLE write_guard(id TEXT PRIMARY KEY NOT NULL, ok INTEGER NOT NULL CHECK(ok=1)) STRICT`,
    `CREATE TRIGGER roster_review_immutable BEFORE UPDATE ON roster_review BEGIN SELECT RAISE(ABORT,'ROSTER_REVIEW_IMMUTABLE'); END`,
    `CREATE TRIGGER roster_review_no_delete BEFORE DELETE ON roster_review BEGIN SELECT RAISE(ABORT,'ROSTER_REVIEW_IMMUTABLE'); END`
  ],
  down:['DROP TABLE write_guard','DROP TABLE change_request','DROP TABLE supervisor_assignment','DROP TABLE roster_member','DROP TABLE roster_review']
},{
  version: 8, name: 'manual-payment-and-contact-ledger',
  up:[
    `CREATE TABLE payment (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), team_id TEXT NOT NULL,
      review_revision INTEGER NOT NULL CHECK(review_revision>0), status TEXT NOT NULL CHECK(status IN('PENDING','CONFIRMED','EXCEPTION','REVERSED')),
      amount_minor INTEGER CHECK(amount_minor>=0), currency TEXT, evidence_ref TEXT, reason_code TEXT NOT NULL,
      actor_id TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL,
      FOREIGN KEY(season_id,team_id) REFERENCES team(season_id,id), UNIQUE(team_id,review_revision),
      CHECK(status<>'CONFIRMED' OR (amount_minor IS NOT NULL AND currency IS NOT NULL AND evidence_ref IS NOT NULL))
    ) STRICT`,
    `CREATE TRIGGER payment_no_update BEFORE UPDATE ON payment BEGIN SELECT RAISE(ABORT,'PAYMENT_APPEND_ONLY'); END`,
    `CREATE TRIGGER payment_no_delete BEFORE DELETE ON payment BEGIN SELECT RAISE(ABORT,'PAYMENT_APPEND_ONLY'); END`,
    `CREATE TABLE contact_event (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), team_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN('FEE_INFO_SENT','FORM2_LINK_SENT','FOLLOWUP_NEEDED','CONTACT_VERIFIED')),
      channel TEXT NOT NULL CHECK(channel IN('WHATSAPP','EMAIL','PHONE','IN_PERSON','OTHER')),
      actor_id TEXT NOT NULL REFERENCES user_account(id), occurred_at TEXT NOT NULL, created_at TEXT NOT NULL,
      FOREIGN KEY(season_id,team_id) REFERENCES team(season_id,id)
    ) STRICT`,
    `CREATE TRIGGER contact_no_update BEFORE UPDATE ON contact_event BEGIN SELECT RAISE(ABORT,'CONTACT_APPEND_ONLY'); END`,
    `CREATE TRIGGER contact_no_delete BEFORE DELETE ON contact_event BEGIN SELECT RAISE(ABORT,'CONTACT_APPEND_ONLY'); END`
  ],
  down:['DROP TABLE contact_event','DROP TABLE payment']
},{
  version: 9, name: 'consent-and-reviewed-team-profile',
  up:[
    `CREATE TABLE file_ref (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id),
      private_locator TEXT NOT NULL, checksum TEXT NOT NULL, mime TEXT NOT NULL, byte_size INTEGER NOT NULL CHECK(byte_size>0),
      classification TEXT NOT NULL CHECK(classification IN('PRIVATE','INTERNAL','PUBLIC_APPROVED')),
      created_at TEXT NOT NULL, UNIQUE(season_id,id)
    ) STRICT`,
    `CREATE TABLE consent_record (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), team_id TEXT NOT NULL,
      submission_id TEXT NOT NULL REFERENCES roster_submission(id), member_ordinal INTEGER NOT NULL CHECK(member_ordinal BETWEEN 1 AND 6),
      revision INTEGER NOT NULL CHECK(revision>0), template_version TEXT NOT NULL, file_id TEXT NOT NULL,
      signer_type TEXT NOT NULL CHECK(signer_type IN('GUARDIAN','LEGAL_GUARDIAN','STUDENT','UNKNOWN')),
      page1_signed INTEGER NOT NULL CHECK(page1_signed IN(0,1)), page2_signed INTEGER NOT NULL CHECK(page2_signed IN(0,1)),
      identity_verified INTEGER NOT NULL CHECK(identity_verified IN(0,1)), publication_consent INTEGER NOT NULL CHECK(publication_consent IN(0,1)),
      original_checked INTEGER NOT NULL CHECK(original_checked IN(0,1)), reviewer_id TEXT NOT NULL REFERENCES user_account(id),
      created_at TEXT NOT NULL,
      FOREIGN KEY(season_id,team_id) REFERENCES team(season_id,id), FOREIGN KEY(season_id,file_id) REFERENCES file_ref(season_id,id),
      UNIQUE(submission_id,member_ordinal,revision)
    ) STRICT`,
    `CREATE TRIGGER consent_no_update BEFORE UPDATE ON consent_record BEGIN SELECT RAISE(ABORT,'CONSENT_APPEND_ONLY'); END`,
    `CREATE TRIGGER consent_no_delete BEFORE DELETE ON consent_record BEGIN SELECT RAISE(ABORT,'CONSENT_APPEND_ONLY'); END`,
    `CREATE TABLE team_profile (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), team_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK(revision>0), bio TEXT NOT NULL, public_organization TEXT, links_json TEXT NOT NULL CHECK(json_valid(links_json)),
      group_photo_id TEXT, review_state TEXT NOT NULL CHECK(review_state IN('DRAFT','APPROVED','REJECTED')),
      author_id TEXT NOT NULL REFERENCES user_account(id), reviewer_id TEXT REFERENCES user_account(id), created_at TEXT NOT NULL,
      FOREIGN KEY(season_id,team_id) REFERENCES team(season_id,id), FOREIGN KEY(season_id,group_photo_id) REFERENCES file_ref(season_id,id),
      UNIQUE(team_id,revision),CHECK(review_state<>'APPROVED' OR reviewer_id IS NOT NULL)
    ) STRICT`,
    `CREATE TRIGGER profile_approved_immutable BEFORE UPDATE ON team_profile WHEN OLD.review_state='APPROVED' BEGIN SELECT RAISE(ABORT,'PROFILE_IMMUTABLE'); END`,
    `CREATE TRIGGER profile_approved_no_delete BEFORE DELETE ON team_profile WHEN OLD.review_state='APPROVED' BEGIN SELECT RAISE(ABORT,'PROFILE_IMMUTABLE'); END`
  ],
  down:['DROP TABLE team_profile','DROP TABLE consent_record','DROP TABLE file_ref']
},{
  version: 10, name: 'import-checkpoints',
  up:[
    `CREATE TABLE import_checkpoint (
      run_id TEXT PRIMARY KEY NOT NULL REFERENCES import_run(id), season_id TEXT NOT NULL REFERENCES season(id), source_key TEXT NOT NULL,
      source_kind TEXT NOT NULL CHECK(source_kind IN('FORM1','FORM2')), state TEXT NOT NULL CHECK(state IN('RUNNING','COMPLETE','FAILED')),
      total_batches INTEGER NOT NULL CHECK(total_batches>=0), committed_batches INTEGER NOT NULL DEFAULT 0 CHECK(committed_batches>=0 AND committed_batches<=total_batches),
      actor_id TEXT REFERENCES user_account(id), epoch_id TEXT, FOREIGN KEY(season_id,epoch_id) REFERENCES authority_epoch(season_id,id)
    ) STRICT`,
    `CREATE UNIQUE INDEX one_running_import ON import_checkpoint(season_id,source_key,source_kind) WHERE state='RUNNING'`
  ],
  down:['DROP TABLE import_checkpoint']
},{
  version: 11, name: 'versioned-submission-evidence',
  up:[
    `CREATE TABLE submission (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), team_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN('PROFILE','ENGINEERING','RESEARCH_REPORT','RESEARCH_SLIDES','SOCIAL_C1','SOCIAL_C2','SOCIAL_C3','SOCIAL_C4')),
      created_at TEXT NOT NULL, FOREIGN KEY(season_id,team_id) REFERENCES team(season_id,id), UNIQUE(team_id,kind), UNIQUE(season_id,id)
    ) STRICT`,
    `CREATE TABLE submission_rev (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), submission_id TEXT NOT NULL,
      number INTEGER NOT NULL CHECK(number>0), source_at TEXT, received_at TEXT NOT NULL,
      time_provenance TEXT NOT NULL CHECK(time_provenance IN('PROVIDER_VERIFIED','MANUAL_EVIDENCE','UNVERIFIED')),
      file_id TEXT, links_json TEXT NOT NULL CHECK(json_valid(links_json)), evidence_ref TEXT NOT NULL,
      rule_version_id TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES user_account(id),
      FOREIGN KEY(season_id,submission_id) REFERENCES submission(season_id,id),
      FOREIGN KEY(season_id,file_id) REFERENCES file_ref(season_id,id),
      FOREIGN KEY(season_id,rule_version_id) REFERENCES rule_version(season_id,id),
      UNIQUE(submission_id,number), UNIQUE(season_id,id)
    ) STRICT`,
    `CREATE TABLE submission_verification (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), submission_rev_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK(revision>0), reviewer_id TEXT NOT NULL REFERENCES user_account(id),
      accessibility TEXT NOT NULL CHECK(accessibility IN('VALID','INVALID','REVIEW_REQUIRED')),
      deadline_status TEXT NOT NULL CHECK(deadline_status IN('ON_TIME','LATE_24H','RECOVERY_ZERO','MISSED','REVIEW_REQUIRED')),
      completion_candidate INTEGER NOT NULL CHECK(completion_candidate IN(0,1)),
      reason_code TEXT NOT NULL, checked_at TEXT NOT NULL,
      FOREIGN KEY(season_id,submission_rev_id) REFERENCES submission_rev(season_id,id), UNIQUE(submission_rev_id,revision)
    ) STRICT`,
    `CREATE TRIGGER submission_rev_no_update BEFORE UPDATE ON submission_rev BEGIN SELECT RAISE(ABORT,'SUBMISSION_IMMUTABLE'); END`,
    `CREATE TRIGGER submission_rev_no_delete BEFORE DELETE ON submission_rev BEGIN SELECT RAISE(ABORT,'SUBMISSION_IMMUTABLE'); END`,
    `CREATE TRIGGER submission_verify_no_update BEFORE UPDATE ON submission_verification BEGIN SELECT RAISE(ABORT,'VERIFICATION_IMMUTABLE'); END`,
    `CREATE TRIGGER submission_verify_no_delete BEFORE DELETE ON submission_verification BEGIN SELECT RAISE(ABORT,'VERIFICATION_IMMUTABLE'); END`,
    `CREATE TRIGGER approved_milestone_no_update BEFORE UPDATE ON milestone WHEN EXISTS(SELECT 1 FROM rule_version r WHERE r.id=OLD.rule_version_id AND r.approval_status='APPROVED') BEGIN SELECT RAISE(ABORT,'MILESTONE_IMMUTABLE'); END`,
    `CREATE TRIGGER approved_milestone_no_delete BEFORE DELETE ON milestone WHEN EXISTS(SELECT 1 FROM rule_version r WHERE r.id=OLD.rule_version_id AND r.approval_status='APPROVED') BEGIN SELECT RAISE(ABORT,'MILESTONE_IMMUTABLE'); END`
  ],
  down:['DROP TRIGGER approved_milestone_no_update','DROP TRIGGER approved_milestone_no_delete','DROP TABLE submission_verification','DROP TABLE submission_rev','DROP TABLE submission']
},{
  version: 12, name: 'attendance-and-original-verification',
  up:[
    `CREATE TABLE attendance (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), team_id TEXT NOT NULL,
      roster_review_id TEXT NOT NULL REFERENCES roster_review(id), event_day INTEGER NOT NULL CHECK(event_day IN(1,2)),
      subject_kind TEXT NOT NULL CHECK(subject_kind IN('MEMBER','SUPERVISOR')), subject_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK(revision>0), state TEXT NOT NULL CHECK(state IN('PRESENT','ABSENT','REVIEW_REQUIRED')),
      check_type TEXT NOT NULL CHECK(check_type IN('IN_PERSON','MANUAL_CORRECTION')), reason_code TEXT NOT NULL,
      actor_id TEXT NOT NULL REFERENCES user_account(id), checked_at TEXT NOT NULL,
      FOREIGN KEY(season_id,team_id) REFERENCES team(season_id,id),
      UNIQUE(team_id,roster_review_id,event_day,subject_kind,subject_id,revision)
    ) STRICT`,
    `CREATE TRIGGER attendance_member_scope BEFORE INSERT ON attendance WHEN NEW.subject_kind='MEMBER' AND NOT EXISTS(SELECT 1 FROM roster_member m WHERE m.id=NEW.subject_id AND m.season_id=NEW.season_id AND m.team_id=NEW.team_id AND m.review_id=NEW.roster_review_id) BEGIN SELECT RAISE(ABORT,'ATTENDANCE_SUBJECT_SCOPE'); END`,
    `CREATE TRIGGER attendance_supervisor_scope BEFORE INSERT ON attendance WHEN NEW.subject_kind='SUPERVISOR' AND NOT EXISTS(SELECT 1 FROM supervisor_assignment s WHERE s.id=NEW.subject_id AND s.season_id=NEW.season_id AND s.team_id=NEW.team_id AND s.review_id=NEW.roster_review_id) BEGIN SELECT RAISE(ABORT,'ATTENDANCE_SUBJECT_SCOPE'); END`,
    `CREATE TRIGGER attendance_no_update BEFORE UPDATE ON attendance BEGIN SELECT RAISE(ABORT,'ATTENDANCE_IMMUTABLE'); END`,
    `CREATE TRIGGER attendance_no_delete BEFORE DELETE ON attendance BEGIN SELECT RAISE(ABORT,'ATTENDANCE_IMMUTABLE'); END`
  ],
  down:['DROP TABLE attendance']
},{
  version: 13, name: 'technical-inspection-evidence',
  up:[
    `ALTER TABLE submission_verification ADD COLUMN engineering_pages INTEGER CHECK(engineering_pages>0)`,
    `ALTER TABLE submission_verification ADD COLUMN engineering_content_verified INTEGER CHECK(engineering_content_verified IN(0,1))`,
    `CREATE TABLE inspection_assignment (
      task_id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL, team_id TEXT NOT NULL,
      FOREIGN KEY(season_id,category_id,task_id) REFERENCES scoped_task(season_id,category_id,id),
      FOREIGN KEY(season_id,team_id) REFERENCES team(season_id,id)
    ) STRICT`,
    `CREATE TRIGGER inspection_assignment_scope BEFORE INSERT ON inspection_assignment
      WHEN NOT EXISTS(SELECT 1 FROM team t JOIN scoped_task task ON task.id=NEW.task_id AND task.season_id=t.season_id AND task.category_id=t.category_id WHERE t.id=NEW.team_id AND t.season_id=NEW.season_id AND t.category_id=NEW.category_id AND task.kind='INSPECTION')
      BEGIN SELECT RAISE(ABORT,'INSPECTION_TASK_SCOPE'); END`,
    `CREATE TABLE inspection (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), team_id TEXT NOT NULL, task_id TEXT NOT NULL REFERENCES inspection_assignment(task_id),
      revision INTEGER NOT NULL CHECK(revision>0), rule_version_id TEXT NOT NULL, config_digest TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN('PASS','FAIL','RECHECK_REQUIRED')), width_mm INTEGER, length_mm INTEGER, height_mm INTEGER,
      manual_wireless INTEGER CHECK(manual_wireless IN(0,1)), safe_observed INTEGER CHECK(safe_observed IN(0,1)),
      reason_code TEXT NOT NULL, inspector_id TEXT NOT NULL REFERENCES user_account(id), checked_at TEXT NOT NULL,
      FOREIGN KEY(season_id,team_id) REFERENCES team(season_id,id), FOREIGN KEY(season_id,rule_version_id) REFERENCES rule_version(season_id,id),
      UNIQUE(team_id,revision)
    ) STRICT`,
    `CREATE TRIGGER inspection_no_update BEFORE UPDATE ON inspection BEGIN SELECT RAISE(ABORT,'INSPECTION_IMMUTABLE'); END`,
    `CREATE TRIGGER inspection_no_delete BEFORE DELETE ON inspection BEGIN SELECT RAISE(ABORT,'INSPECTION_IMMUTABLE'); END`
  ],
  down:['DROP TABLE inspection','DROP TABLE inspection_assignment','ALTER TABLE submission_verification DROP COLUMN engineering_content_verified','ALTER TABLE submission_verification DROP COLUMN engineering_pages']
},{
  version: 14, name: 'draft-robotics-schedule',
  up:[
    `CREATE TABLE venue_resource (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), type TEXT NOT NULL CHECK(type IN('FIELD','ROOM','STATION','DESK')),
      label TEXT NOT NULL, capacity INTEGER NOT NULL CHECK(capacity>0), active INTEGER NOT NULL CHECK(active IN(0,1)), UNIQUE(season_id,id)
    ) STRICT`,
    `CREATE TABLE schedule_proposal (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), rule_version_id TEXT NOT NULL,
      seed TEXT NOT NULL, input_digest TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN('DRAFT','REVIEW_REQUIRED','APPROVED','SUPERSEDED')),
      created_at TEXT NOT NULL, FOREIGN KEY(season_id,rule_version_id) REFERENCES rule_version(season_id,id), UNIQUE(season_id,id)
    ) STRICT`,
    `CREATE TABLE schedule_slot (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), resource_id TEXT NOT NULL, proposal_id TEXT NOT NULL,
      starts_at TEXT NOT NULL, ends_at TEXT NOT NULL CHECK(ends_at>starts_at), state TEXT NOT NULL CHECK(state IN('DRAFT','ACTIVE','CANCELED')),
      FOREIGN KEY(season_id,resource_id) REFERENCES venue_resource(season_id,id), FOREIGN KEY(season_id,proposal_id) REFERENCES schedule_proposal(season_id,id),
      UNIQUE(proposal_id,resource_id,starts_at), UNIQUE(season_id,id)
    ) STRICT`,
    `CREATE TABLE round (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL, schedule_slot_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN('NORMAL','SUPPORT','TIE_BREAK','SKILLS')), ordinal INTEGER NOT NULL CHECK(ordinal>0),
      state TEXT NOT NULL CHECK(state IN('DRAFT','PLANNED','READY','RUNNING','ENDED','VOID')),
      FOREIGN KEY(season_id,category_id) REFERENCES category(season_id,id), FOREIGN KEY(season_id,schedule_slot_id) REFERENCES schedule_slot(season_id,id),
      UNIQUE(schedule_slot_id), UNIQUE(season_id,category_id,id)
    ) STRICT`,
    `CREATE TABLE round_slot (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL,
      round_id TEXT NOT NULL, slot TEXT NOT NULL CHECK(slot IN('A','B','SOLO')), team_id TEXT NOT NULL,
      count_in_ranking INTEGER NOT NULL CHECK(count_in_ranking IN(0,1)),
      FOREIGN KEY(season_id,category_id,round_id) REFERENCES round(season_id,category_id,id),
      FOREIGN KEY(season_id,team_id) REFERENCES team(season_id,id), UNIQUE(round_id,slot), UNIQUE(round_id,team_id)
    ) STRICT`,
    `CREATE TRIGGER round_slot_category BEFORE INSERT ON round_slot WHEN NOT EXISTS(SELECT 1 FROM team t WHERE t.id=NEW.team_id AND t.season_id=NEW.season_id AND t.category_id=NEW.category_id) BEGIN SELECT RAISE(ABORT,'ROUND_CATEGORY_SCOPE'); END`
  ],
  down:['DROP TABLE round_slot','DROP TABLE round','DROP TABLE schedule_slot','DROP TABLE schedule_proposal','DROP TABLE venue_resource']
},{
  version: 15, name: 'field-layout-draw-and-attempt-history',
  up:[
    `CREATE TABLE field_layout (
      id TEXT PRIMARY KEY NOT NULL, version TEXT NOT NULL UNIQUE, digest TEXT NOT NULL,
      width_mm INTEGER NOT NULL CHECK(width_mm>0), height_mm INTEGER NOT NULL CHECK(height_mm>0),
      verification_state TEXT NOT NULL CHECK(verification_state IN('DIGITAL_VERIFIED','FIELD_VERIFIED')), created_at TEXT NOT NULL
    ) STRICT`,
    `CREATE TABLE field_position (
      id TEXT PRIMARY KEY NOT NULL, layout_id TEXT NOT NULL REFERENCES field_layout(id), code TEXT NOT NULL,
      group_code TEXT NOT NULL CHECK(group_code IN('SEA','FOREST','RIVER','MOUNTAIN')), x_mm INTEGER NOT NULL CHECK(x_mm>=0), y_mm INTEGER NOT NULL CHECK(y_mm>=0),
      UNIQUE(layout_id,code), UNIQUE(layout_id,id)
    ) STRICT`,
    `CREATE TABLE round_task_link (
      task_id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL, round_id TEXT NOT NULL,
      FOREIGN KEY(season_id,category_id,task_id) REFERENCES scoped_task(season_id,category_id,id),
      FOREIGN KEY(season_id,category_id,round_id) REFERENCES round(season_id,category_id,id)
    ) STRICT`,
    `CREATE TABLE draw (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL, round_id TEXT NOT NULL UNIQUE,
      layout_id TEXT NOT NULL REFERENCES field_layout(id), rule_version_id TEXT NOT NULL, positions_digest TEXT NOT NULL,
      drawn_by TEXT NOT NULL REFERENCES user_account(id), drawn_at TEXT NOT NULL,
      FOREIGN KEY(season_id,category_id,round_id) REFERENCES round(season_id,category_id,id),
      FOREIGN KEY(season_id,rule_version_id) REFERENCES rule_version(season_id,id), UNIQUE(round_id,id)
    ) STRICT`,
    `CREATE TABLE draw_piece (
      id TEXT PRIMARY KEY NOT NULL, draw_id TEXT NOT NULL REFERENCES draw(id), piece_code TEXT NOT NULL, position_id TEXT NOT NULL REFERENCES field_position(id),
      kind TEXT NOT NULL CHECK(kind IN('FIRE','WASTE','BROWN')), UNIQUE(draw_id,piece_code), UNIQUE(draw_id,position_id)
    ) STRICT`,
    `CREATE TABLE draw_seal (draw_id TEXT PRIMARY KEY NOT NULL REFERENCES draw(id), sealed_at TEXT NOT NULL) STRICT`,
    `CREATE TABLE round_attempt (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL, round_id TEXT NOT NULL, draw_id TEXT NOT NULL,
      rule_version_id TEXT NOT NULL, epoch_id TEXT NOT NULL, attempt_no INTEGER NOT NULL CHECK(attempt_no>0),
      state TEXT NOT NULL CHECK(state IN('PLANNED','RUNNING','ENDED','VOID')),
      judges_mode TEXT NOT NULL CHECK(judges_mode IN('UNASSIGNED','SINGLE','DUAL')),
      void_reason TEXT, created_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
      FOREIGN KEY(season_id,category_id,round_id) REFERENCES round(season_id,category_id,id), FOREIGN KEY(round_id,draw_id) REFERENCES draw(round_id,id),
      FOREIGN KEY(season_id,rule_version_id) REFERENCES rule_version(season_id,id), FOREIGN KEY(season_id,epoch_id) REFERENCES authority_epoch(season_id,id),
      UNIQUE(round_id,attempt_no), UNIQUE(round_id,id), UNIQUE(season_id,category_id,id)
    ) STRICT`,
    `CREATE UNIQUE INDEX one_effective_attempt ON round_attempt(round_id) WHERE state<>'VOID'`,
    `CREATE TRIGGER field_position_no_update BEFORE UPDATE ON field_position BEGIN SELECT RAISE(ABORT,'LAYOUT_IMMUTABLE'); END`,
    `CREATE TRIGGER field_position_no_delete BEFORE DELETE ON field_position BEGIN SELECT RAISE(ABORT,'LAYOUT_IMMUTABLE'); END`,
    `CREATE TRIGGER draw_piece_sealed BEFORE INSERT ON draw_piece WHEN EXISTS(SELECT 1 FROM draw_seal WHERE draw_id=NEW.draw_id) BEGIN SELECT RAISE(ABORT,'DRAW_IMMUTABLE'); END`,
    `CREATE TRIGGER draw_seal_valid BEFORE INSERT ON draw_seal WHEN NOT EXISTS(
      SELECT 1 FROM draw d JOIN category c ON c.id=d.category_id AND c.season_id=d.season_id WHERE d.id=NEW.draw_id AND
      (SELECT COUNT(*) FROM draw_piece p JOIN field_position f ON f.id=p.position_id WHERE p.draw_id=d.id AND p.kind='FIRE' AND f.group_code='FOREST')=3 AND
      (SELECT COUNT(*) FROM draw_piece p JOIN field_position f ON f.id=p.position_id WHERE p.draw_id=d.id AND p.kind='WASTE' AND f.group_code='SEA')=1 AND
      (SELECT COUNT(*) FROM draw_piece p JOIN field_position f ON f.id=p.position_id WHERE p.draw_id=d.id AND p.kind='WASTE' AND f.group_code='RIVER')=2 AND
      (SELECT COUNT(*) FROM draw_piece p JOIN field_position f ON f.id=p.position_id WHERE p.draw_id=d.id AND p.kind='BROWN' AND f.group_code='MOUNTAIN')=CASE WHEN c.code='UNI' THEN 1 ELSE 0 END AND
      (SELECT COUNT(*) FROM draw_piece WHERE draw_id=d.id)=CASE WHEN c.code='UNI' THEN 7 ELSE 6 END)
      BEGIN SELECT RAISE(ABORT,'DRAW_INVALID'); END`,
    `CREATE TRIGGER draw_seal_no_delete BEFORE DELETE ON draw_seal BEGIN SELECT RAISE(ABORT,'DRAW_IMMUTABLE'); END`,
    `CREATE TRIGGER attempt_requires_seal BEFORE INSERT ON round_attempt WHEN NOT EXISTS(SELECT 1 FROM draw_seal s JOIN draw d ON d.id=s.draw_id WHERE s.draw_id=NEW.draw_id AND d.rule_version_id=NEW.rule_version_id) BEGIN SELECT RAISE(ABORT,'DRAW_UNSEALED'); END`,
    `CREATE TRIGGER draw_no_update BEFORE UPDATE ON draw BEGIN SELECT RAISE(ABORT,'DRAW_IMMUTABLE'); END`,
    `CREATE TRIGGER draw_no_delete BEFORE DELETE ON draw BEGIN SELECT RAISE(ABORT,'DRAW_IMMUTABLE'); END`,
    `CREATE TRIGGER draw_piece_no_update BEFORE UPDATE ON draw_piece BEGIN SELECT RAISE(ABORT,'DRAW_IMMUTABLE'); END`,
    `CREATE TRIGGER draw_piece_no_delete BEFORE DELETE ON draw_piece BEGIN SELECT RAISE(ABORT,'DRAW_IMMUTABLE'); END`,
    `CREATE TRIGGER draw_position_scope BEFORE INSERT ON draw_piece WHEN NOT EXISTS(SELECT 1 FROM draw d JOIN field_position p ON p.layout_id=d.layout_id WHERE d.id=NEW.draw_id AND p.id=NEW.position_id) BEGIN SELECT RAISE(ABORT,'DRAW_POSITION_SCOPE'); END`,
    `CREATE TRIGGER attempt_identity_immutable BEFORE UPDATE ON round_attempt WHEN OLD.round_id<>NEW.round_id OR OLD.draw_id<>NEW.draw_id OR OLD.attempt_no<>NEW.attempt_no OR OLD.rule_version_id<>NEW.rule_version_id OR OLD.epoch_id<>NEW.epoch_id OR OLD.state='VOID' BEGIN SELECT RAISE(ABORT,'ATTEMPT_IDENTITY_IMMUTABLE'); END`,
    `CREATE TRIGGER attempt_no_delete BEFORE DELETE ON round_attempt BEGIN SELECT RAISE(ABORT,'ATTEMPT_IMMUTABLE'); END`
  ],
  down:['DROP TABLE round_attempt','DROP TABLE draw_seal','DROP TABLE draw_piece','DROP TABLE draw','DROP TABLE round_task_link','DROP TABLE field_position','DROP TABLE field_layout']
},{
  version: 16, name: 'round-judge-and-camera-assignments',
  up:[
    `CREATE TABLE round_judge_assignment (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL, attempt_id TEXT NOT NULL,
      task_id TEXT NOT NULL UNIQUE REFERENCES round_task_link(task_id), user_id TEXT NOT NULL REFERENCES user_account(id),
      role TEXT NOT NULL CHECK(role IN('SINGLE','A','B')), allowed_round_slot_id TEXT REFERENCES round_slot(id),
      state TEXT NOT NULL CHECK(state IN('ACTIVE','REVOKED')), assigned_by TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL,
      CHECK((role='SINGLE' AND allowed_round_slot_id IS NULL) OR (role IN('A','B') AND allowed_round_slot_id IS NOT NULL)),
      FOREIGN KEY(season_id,category_id,attempt_id) REFERENCES round_attempt(season_id,category_id,id)
    ) STRICT`,
    `CREATE UNIQUE INDEX one_active_judge_role ON round_judge_assignment(attempt_id,role) WHERE state='ACTIVE'`,
    `CREATE UNIQUE INDEX one_active_judge_person ON round_judge_assignment(attempt_id,user_id) WHERE state='ACTIVE'`,
    `CREATE TABLE round_camera_assignment (
      id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL, attempt_id TEXT NOT NULL,
      task_id TEXT NOT NULL UNIQUE REFERENCES round_task_link(task_id), user_id TEXT NOT NULL REFERENCES user_account(id),
      state TEXT NOT NULL CHECK(state IN('ACTIVE','REVOKED')), assigned_by TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL,
      FOREIGN KEY(season_id,category_id,attempt_id) REFERENCES round_attempt(season_id,category_id,id)
    ) STRICT`,
    `CREATE UNIQUE INDEX one_active_camera ON round_camera_assignment(attempt_id) WHERE state='ACTIVE'`,
    `CREATE TRIGGER judge_camera_exclusive BEFORE INSERT ON round_judge_assignment WHEN EXISTS(SELECT 1 FROM round_camera_assignment c WHERE c.attempt_id=NEW.attempt_id AND c.user_id=NEW.user_id AND c.state='ACTIVE') BEGIN SELECT RAISE(ABORT,'STAFF_ROLE_CONFLICT'); END`,
    `CREATE TRIGGER camera_judge_exclusive BEFORE INSERT ON round_camera_assignment WHEN EXISTS(SELECT 1 FROM round_judge_assignment j WHERE j.attempt_id=NEW.attempt_id AND j.user_id=NEW.user_id AND j.state='ACTIVE') BEGIN SELECT RAISE(ABORT,'STAFF_ROLE_CONFLICT'); END`,
    `CREATE TRIGGER judge_slot_scope BEFORE INSERT ON round_judge_assignment WHEN NOT EXISTS(
        SELECT 1 FROM round_attempt a JOIN round_task_link l ON l.round_id=a.round_id AND l.season_id=a.season_id AND l.category_id=a.category_id
        JOIN scoped_task t ON t.id=l.task_id AND t.kind='ROBOTICS' AND t.assigned_user_id=NEW.user_id
        WHERE a.id=NEW.attempt_id AND a.state='PLANNED' AND l.task_id=NEW.task_id AND (NEW.role='SINGLE' OR EXISTS(SELECT 1 FROM round_slot rs WHERE rs.id=NEW.allowed_round_slot_id AND rs.round_id=a.round_id AND rs.slot=NEW.role)))
        BEGIN SELECT RAISE(ABORT,'JUDGE_SCOPE'); END`,
    `CREATE TRIGGER camera_task_scope BEFORE INSERT ON round_camera_assignment WHEN NOT EXISTS(
        SELECT 1 FROM round_attempt a JOIN round_task_link l ON l.round_id=a.round_id AND l.season_id=a.season_id AND l.category_id=a.category_id
        JOIN scoped_task t ON t.id=l.task_id AND t.kind='VOLUNTEER' AND t.assigned_user_id=NEW.user_id WHERE a.id=NEW.attempt_id AND a.state='PLANNED' AND l.task_id=NEW.task_id)
        BEGIN SELECT RAISE(ABORT,'CAMERA_SCOPE'); END`
  ],
  down:['DROP TABLE round_camera_assignment','DROP TABLE round_judge_assignment']
},{
 version:17,name:'immutable-judge-cards',
 up:[
 `CREATE TABLE judge_card (
   id TEXT PRIMARY KEY NOT NULL, assignment_id TEXT NOT NULL UNIQUE REFERENCES round_judge_assignment(id), attempt_id TEXT NOT NULL REFERENCES round_attempt(id),
   created_at TEXT NOT NULL
 ) STRICT`,
 `CREATE TABLE judge_card_rev (
   id TEXT PRIMARY KEY NOT NULL, card_id TEXT NOT NULL REFERENCES judge_card(id), num INTEGER NOT NULL CHECK(num>0),
   author_id TEXT NOT NULL REFERENCES user_account(id), epoch_id TEXT NOT NULL REFERENCES authority_epoch(id), client_command_uuid TEXT NOT NULL,
   state TEXT NOT NULL CHECK(state IN('DRAFT','SUBMITTED')), source TEXT NOT NULL CHECK(source IN('DIGITAL','PAPER','OFFLINE')),
   shared_json TEXT NOT NULL CHECK(json_valid(shared_json)), shared_hash TEXT NOT NULL, team_json TEXT NOT NULL CHECK(json_valid(team_json)), digest TEXT NOT NULL,
   created_at TEXT NOT NULL, UNIQUE(card_id,num), UNIQUE(author_id,epoch_id,client_command_uuid)
 ) STRICT`,
 `CREATE TRIGGER judge_card_scope BEFORE INSERT ON judge_card WHEN NOT EXISTS(SELECT 1 FROM round_judge_assignment a WHERE a.id=NEW.assignment_id AND a.attempt_id=NEW.attempt_id AND a.state='ACTIVE') BEGIN SELECT RAISE(ABORT,'CARD_SCOPE'); END`,
 `CREATE TRIGGER judge_revision_immutable BEFORE UPDATE ON judge_card_rev BEGIN SELECT RAISE(ABORT,'CARD_IMMUTABLE'); END`,
 `CREATE TRIGGER judge_revision_no_delete BEFORE DELETE ON judge_card_rev BEGIN SELECT RAISE(ABORT,'CARD_IMMUTABLE'); END`
 ],
 down:['DROP TABLE judge_card_rev','DROP TABLE judge_card']
},{
 version:18,name:'shared-facts-reconciliation',
 up:[
 `CREATE TABLE shared_match_rev (
  id TEXT PRIMARY KEY NOT NULL, attempt_id TEXT NOT NULL REFERENCES round_attempt(id), rev INTEGER NOT NULL CHECK(rev>0),
  mode TEXT NOT NULL CHECK(mode IN('SINGLE','DUAL')), status TEXT NOT NULL CHECK(status IN('PENDING','CONFLICT','MATCHED','REVIEW_REQUIRED')),
  input_digest TEXT NOT NULL, canonical_shared_hash TEXT, conflicts_json TEXT NOT NULL CHECK(json_valid(conflicts_json)),
  breakdown_json TEXT CHECK(breakdown_json IS NULL OR json_valid(breakdown_json)), actor_id TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL,
  UNIQUE(attempt_id,rev), UNIQUE(attempt_id,input_digest)
 ) STRICT`,
 `CREATE TABLE match_card_ref (
  match_id TEXT NOT NULL REFERENCES shared_match_rev(id), card_rev_id TEXT NOT NULL REFERENCES judge_card_rev(id),
  role TEXT NOT NULL CHECK(role IN('SINGLE','A','B')), PRIMARY KEY(match_id,role), UNIQUE(match_id,card_rev_id)
 ) STRICT`,
 `CREATE TRIGGER shared_match_immutable BEFORE UPDATE ON shared_match_rev BEGIN SELECT RAISE(ABORT,'MATCH_IMMUTABLE'); END`,
 `CREATE TRIGGER shared_match_no_delete BEFORE DELETE ON shared_match_rev BEGIN SELECT RAISE(ABORT,'MATCH_IMMUTABLE'); END`,
 `CREATE TRIGGER match_ref_scope BEFORE INSERT ON match_card_ref WHEN NOT EXISTS(
   SELECT 1 FROM shared_match_rev m JOIN judge_card_rev v ON v.id=NEW.card_rev_id JOIN judge_card c ON c.id=v.card_id JOIN round_judge_assignment a ON a.id=c.assignment_id
   WHERE m.id=NEW.match_id AND c.attempt_id=m.attempt_id AND v.state='SUBMITTED' AND a.role=NEW.role
 ) BEGIN SELECT RAISE(ABORT,'MATCH_REFERENCE_SCOPE'); END`,
 `CREATE TRIGGER match_ref_no_update BEFORE UPDATE ON match_card_ref BEGIN SELECT RAISE(ABORT,'MATCH_IMMUTABLE'); END`,
 `CREATE TRIGGER match_ref_no_delete BEFORE DELETE ON match_card_ref BEGIN SELECT RAISE(ABORT,'MATCH_IMMUTABLE'); END`
 ],
 down:['DROP TABLE match_card_ref','DROP TABLE shared_match_rev']
},{
 version:19,name:'chief-approval-and-correction',
 up:[
 `CREATE TABLE round_approval (
  id TEXT PRIMARY KEY NOT NULL, attempt_id TEXT NOT NULL REFERENCES round_attempt(id), match_id TEXT NOT NULL UNIQUE REFERENCES shared_match_rev(id),
  revision INTEGER NOT NULL CHECK(revision>0), input_digest TEXT NOT NULL, approver_id TEXT NOT NULL REFERENCES user_account(id),
  reason_code TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(attempt_id,revision)
 ) STRICT`,
 `CREATE TABLE round_score_rev (
  id TEXT PRIMARY KEY NOT NULL, approval_id TEXT NOT NULL REFERENCES round_approval(id), round_slot_id TEXT NOT NULL REFERENCES round_slot(id),
  slot TEXT NOT NULL CHECK(slot IN('A','B','SOLO')), score INTEGER NOT NULL CHECK(score BETWEEN 0 AND 250), violation_count INTEGER NOT NULL CHECK(violation_count>=0),
  count_in_ranking INTEGER NOT NULL CHECK(count_in_ranking IN(0,1)), breakdown_json TEXT NOT NULL CHECK(json_valid(breakdown_json)), UNIQUE(approval_id,slot), UNIQUE(approval_id,round_slot_id)
 ) STRICT`,
 `CREATE TABLE round_correction_request (
  id TEXT PRIMARY KEY NOT NULL, attempt_id TEXT NOT NULL REFERENCES round_attempt(id), prior_approval_id TEXT REFERENCES round_approval(id),
  match_id TEXT REFERENCES shared_match_rev(id), state TEXT NOT NULL CHECK(state IN('OPEN','CLOSED')), requested_by TEXT NOT NULL REFERENCES user_account(id),
  reason_code TEXT NOT NULL, decision_ref TEXT NOT NULL, created_at TEXT NOT NULL, closed_at TEXT
 ) STRICT`,
 `CREATE UNIQUE INDEX one_open_round_correction ON round_correction_request(attempt_id) WHERE state='OPEN'`,
 `CREATE TRIGGER approval_scope BEFORE INSERT ON round_approval WHEN NOT EXISTS(SELECT 1 FROM shared_match_rev m JOIN round_attempt a ON a.id=m.attempt_id WHERE m.id=NEW.match_id AND m.attempt_id=NEW.attempt_id AND m.input_digest=NEW.input_digest AND m.status='MATCHED' AND a.state='ENDED') BEGIN SELECT RAISE(ABORT,'APPROVAL_SCOPE'); END`,
 `CREATE TRIGGER score_slot_scope BEFORE INSERT ON round_score_rev WHEN NOT EXISTS(SELECT 1 FROM round_approval p JOIN round_attempt a ON a.id=p.attempt_id JOIN round_slot s ON s.round_id=a.round_id JOIN category c ON c.id=a.category_id AND c.season_id=a.season_id WHERE p.id=NEW.approval_id AND s.id=NEW.round_slot_id AND s.slot=NEW.slot AND s.count_in_ranking=NEW.count_in_ranking AND NEW.score<=c.max_round_score) BEGIN SELECT RAISE(ABORT,'SCORE_SLOT_SCOPE'); END`,
 `CREATE TRIGGER approval_immutable BEFORE UPDATE ON round_approval BEGIN SELECT RAISE(ABORT,'APPROVAL_IMMUTABLE'); END`,
 `CREATE TRIGGER approval_no_delete BEFORE DELETE ON round_approval BEGIN SELECT RAISE(ABORT,'APPROVAL_IMMUTABLE'); END`,
 `CREATE TRIGGER score_immutable BEFORE UPDATE ON round_score_rev BEGIN SELECT RAISE(ABORT,'SCORE_IMMUTABLE'); END`,
 `CREATE TRIGGER score_no_delete BEFORE DELETE ON round_score_rev BEGIN SELECT RAISE(ABORT,'SCORE_IMMUTABLE'); END`,
 `CREATE TRIGGER correction_immutable BEFORE UPDATE ON round_correction_request WHEN OLD.state='CLOSED' OR NEW.state<>'CLOSED' OR OLD.id<>NEW.id OR OLD.attempt_id<>NEW.attempt_id OR OLD.reason_code<>NEW.reason_code OR OLD.decision_ref<>NEW.decision_ref OR OLD.requested_by<>NEW.requested_by OR NEW.closed_at IS NULL BEGIN SELECT RAISE(ABORT,'CORRECTION_IMMUTABLE'); END`,
 `CREATE TRIGGER correction_no_delete BEFORE DELETE ON round_correction_request BEGIN SELECT RAISE(ABORT,'CORRECTION_IMMUTABLE'); END`
 ],
 down:['DROP TABLE round_correction_request','DROP TABLE round_score_rev','DROP TABLE round_approval']
},{
 version:20,name:'component-evaluation-cards',
 up:[
 `CREATE TABLE evaluation_assignment (
  task_id TEXT PRIMARY KEY NOT NULL REFERENCES scoped_task(id), season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL, team_id TEXT NOT NULL REFERENCES team(id),
  department TEXT NOT NULL CHECK(department IN('RESEARCH','SOCIAL')), component TEXT NOT NULL,
  rule_version_id TEXT NOT NULL REFERENCES rule_version(id), CHECK((department='RESEARCH' AND component IN('REPORT','PRESENTATION','DISCUSSION')) OR (department='SOCIAL' AND component IN('C1','C2','C3','C4')))
 ) STRICT`,
 `CREATE TABLE evaluation_chief_scope (
  task_id TEXT PRIMARY KEY NOT NULL REFERENCES scoped_task(id), season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL, team_id TEXT NOT NULL REFERENCES team(id),
  department TEXT NOT NULL CHECK(department IN('RESEARCH','SOCIAL')), component TEXT NOT NULL, rule_version_id TEXT NOT NULL REFERENCES rule_version(id)
 ) STRICT`,
 `CREATE TABLE evaluation_card_rev (
  id TEXT PRIMARY KEY NOT NULL, task_id TEXT NOT NULL REFERENCES evaluation_assignment(task_id), rev INTEGER NOT NULL CHECK(rev>0), author_id TEXT NOT NULL REFERENCES user_account(id),
  epoch_id TEXT NOT NULL REFERENCES authority_epoch(id), command_uuid TEXT NOT NULL, payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  score_n TEXT NOT NULL, score_d TEXT NOT NULL, digest TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(task_id,rev), UNIQUE(author_id,epoch_id,command_uuid)
 ) STRICT`,
 `CREATE TABLE evaluation_approval (
  id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL, team_id TEXT NOT NULL REFERENCES team(id), department TEXT NOT NULL, component TEXT NOT NULL,
  rule_version_id TEXT NOT NULL REFERENCES rule_version(id), revision INTEGER NOT NULL CHECK(revision>0), input_digest TEXT NOT NULL,
  score_n TEXT NOT NULL, score_d TEXT NOT NULL, approver_id TEXT NOT NULL REFERENCES user_account(id), reason_code TEXT NOT NULL,
  decision_ref TEXT, created_at TEXT NOT NULL, UNIQUE(team_id,department,component,rule_version_id,revision)
 ) STRICT`,
 `CREATE TABLE evaluation_approval_ref (approval_id TEXT NOT NULL REFERENCES evaluation_approval(id), card_rev_id TEXT NOT NULL REFERENCES evaluation_card_rev(id), PRIMARY KEY(approval_id,card_rev_id)) STRICT`,
 `CREATE TRIGGER evaluation_card_immutable BEFORE UPDATE ON evaluation_card_rev BEGIN SELECT RAISE(ABORT,'EVALUATION_IMMUTABLE'); END`,
 `CREATE TRIGGER evaluation_card_no_delete BEFORE DELETE ON evaluation_card_rev BEGIN SELECT RAISE(ABORT,'EVALUATION_IMMUTABLE'); END`,
 `CREATE TRIGGER evaluation_approval_immutable BEFORE UPDATE ON evaluation_approval BEGIN SELECT RAISE(ABORT,'EVALUATION_IMMUTABLE'); END`,
 `CREATE TRIGGER evaluation_approval_no_delete BEFORE DELETE ON evaluation_approval BEGIN SELECT RAISE(ABORT,'EVALUATION_IMMUTABLE'); END`,
 `CREATE TRIGGER evaluation_ref_scope BEFORE INSERT ON evaluation_approval_ref WHEN NOT EXISTS(
  SELECT 1 FROM evaluation_approval p JOIN evaluation_card_rev v ON v.id=NEW.card_rev_id JOIN evaluation_assignment a ON a.task_id=v.task_id
  WHERE p.id=NEW.approval_id AND p.season_id=a.season_id AND p.category_id=a.category_id AND p.team_id=a.team_id AND p.department=a.department AND p.component=a.component AND p.rule_version_id=a.rule_version_id
 ) BEGIN SELECT RAISE(ABORT,'EVALUATION_REF_SCOPE'); END`
 ],
 down:['DROP TABLE evaluation_approval_ref','DROP TABLE evaluation_approval','DROP TABLE evaluation_card_rev','DROP TABLE evaluation_chief_scope','DROP TABLE evaluation_assignment']
},{
 version:21,name:'phase-limited-announcement-snapshots',
 up:[
 `CREATE TABLE phase_announcement (
  id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL, rule_version_id TEXT NOT NULL REFERENCES rule_version(id),
  phase TEXT NOT NULL CHECK(phase IN('RESEARCH_PARTIAL','SOCIAL_COUNT')), revision INTEGER NOT NULL CHECK(revision>0),
  input_digest TEXT NOT NULL, projection_json TEXT NOT NULL CHECK(json_valid(projection_json)),
  announced_at TEXT NOT NULL, appeal_until TEXT NOT NULL CHECK(appeal_until>=announced_at),
  epoch_id TEXT NOT NULL REFERENCES authority_epoch(id), approver_id TEXT NOT NULL REFERENCES user_account(id),
  created_at TEXT NOT NULL, FOREIGN KEY(season_id,category_id) REFERENCES category(season_id,id), UNIQUE(season_id,category_id,phase,revision)
 ) STRICT`,
 `CREATE TRIGGER phase_announcement_immutable BEFORE UPDATE ON phase_announcement BEGIN SELECT RAISE(ABORT,'PHASE_IMMUTABLE'); END`,
 `CREATE TRIGGER phase_announcement_no_delete BEFORE DELETE ON phase_announcement BEGIN SELECT RAISE(ABORT,'PHASE_IMMUTABLE'); END`
 ],
 down:['DROP TABLE phase_announcement']
},{
 version:22,name:'evaluation-submission-revision-binding',
 up:[
 `ALTER TABLE evaluation_assignment ADD COLUMN submission_rev_id TEXT REFERENCES submission_rev(id)`,
 `ALTER TABLE evaluation_chief_scope ADD COLUMN submission_rev_id TEXT REFERENCES submission_rev(id)`,
 `ALTER TABLE evaluation_approval ADD COLUMN submission_rev_id TEXT REFERENCES submission_rev(id)`,
 `CREATE TRIGGER evaluation_assignment_submission_scope BEFORE INSERT ON evaluation_assignment WHEN NEW.submission_rev_id IS NOT NULL AND NOT EXISTS(
 SELECT 1 FROM submission_rev r JOIN submission s ON s.id=r.submission_id AND s.season_id=r.season_id WHERE r.id=NEW.submission_rev_id AND s.team_id=NEW.team_id AND s.season_id=NEW.season_id AND r.rule_version_id=NEW.rule_version_id AND ((NEW.department='SOCIAL' AND s.kind='SOCIAL_'||NEW.component) OR (NEW.department='RESEARCH' AND ((NEW.component='REPORT' AND s.kind='RESEARCH_REPORT') OR (NEW.component='PRESENTATION' AND s.kind='RESEARCH_SLIDES'))))
 ) BEGIN SELECT RAISE(ABORT,'EVALUATION_SUBMISSION_SCOPE'); END`,
 `CREATE TRIGGER evaluation_assignment_submission_immutable BEFORE UPDATE OF submission_rev_id ON evaluation_assignment WHEN OLD.submission_rev_id IS NOT NEW.submission_rev_id BEGIN SELECT RAISE(ABORT,'EVALUATION_SUBMISSION_IMMUTABLE'); END`,
 `CREATE TRIGGER evaluation_chief_submission_scope BEFORE INSERT ON evaluation_chief_scope WHEN NEW.submission_rev_id IS NOT NULL AND NOT EXISTS(
 SELECT 1 FROM submission_rev r JOIN submission s ON s.id=r.submission_id AND s.season_id=r.season_id WHERE r.id=NEW.submission_rev_id AND s.team_id=NEW.team_id AND s.season_id=NEW.season_id AND r.rule_version_id=NEW.rule_version_id AND ((NEW.department='SOCIAL' AND s.kind='SOCIAL_'||NEW.component) OR (NEW.department='RESEARCH' AND ((NEW.component='REPORT' AND s.kind='RESEARCH_REPORT') OR (NEW.component='PRESENTATION' AND s.kind='RESEARCH_SLIDES'))))
 ) BEGIN SELECT RAISE(ABORT,'EVALUATION_SUBMISSION_SCOPE'); END`
 ],
 down:['DROP TRIGGER evaluation_assignment_submission_scope','DROP TRIGGER evaluation_assignment_submission_immutable','DROP TRIGGER evaluation_chief_submission_scope','ALTER TABLE evaluation_approval DROP COLUMN submission_rev_id','ALTER TABLE evaluation_chief_scope DROP COLUMN submission_rev_id','ALTER TABLE evaluation_assignment DROP COLUMN submission_rev_id']
},{
 version:23,name:'appeal-and-correction-ledger',
 up:[
 `CREATE TABLE round_announcement (id TEXT PRIMARY KEY NOT NULL, attempt_id TEXT NOT NULL REFERENCES round_attempt(id), approval_id TEXT NOT NULL UNIQUE REFERENCES round_approval(id), revision INTEGER NOT NULL, projection_json TEXT NOT NULL CHECK(json_valid(projection_json)), announced_at TEXT NOT NULL, appeal_until TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES user_account(id), UNIQUE(attempt_id,revision)) STRICT`,
 `CREATE TABLE appeal (id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL, category_id TEXT NOT NULL, team_id TEXT NOT NULL, representative_id TEXT NOT NULL REFERENCES roster_member(id), round_announcement_id TEXT REFERENCES round_announcement(id), phase_announcement_id TEXT REFERENCES phase_announcement(id), kind TEXT NOT NULL CHECK(kind IN('ROUND_SCORE','RESEARCH_REPORT','RESEARCH_PRESENTATION','SOCIAL_OMISSION')), reason_code TEXT NOT NULL, evidence_ref TEXT NOT NULL, received_at TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES user_account(id), epoch_id TEXT NOT NULL REFERENCES authority_epoch(id), FOREIGN KEY(season_id,category_id) REFERENCES category(season_id,id), FOREIGN KEY(season_id,team_id) REFERENCES team(season_id,id), CHECK((round_announcement_id IS NULL)<>(phase_announcement_id IS NULL))) STRICT`,
 `CREATE TABLE appeal_decision (id TEXT PRIMARY KEY NOT NULL, appeal_id TEXT NOT NULL UNIQUE REFERENCES appeal(id), decision TEXT NOT NULL CHECK(decision IN('ACCEPTED','REJECTED')), reason_code TEXT NOT NULL, decision_ref TEXT NOT NULL, correction_ref TEXT, reviewer_id TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL) STRICT`,
 `CREATE TABLE internal_notice (id TEXT PRIMARY KEY NOT NULL, decision_id TEXT NOT NULL UNIQUE REFERENCES appeal_decision(id), team_id TEXT NOT NULL REFERENCES team(id), created_at TEXT NOT NULL) STRICT`,
 `CREATE TABLE evaluation_correction_request (id TEXT PRIMARY KEY NOT NULL, prior_approval_id TEXT NOT NULL UNIQUE REFERENCES evaluation_approval(id), decision_id TEXT NOT NULL UNIQUE REFERENCES appeal_decision(id), requested_by TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL, closed_at TEXT) STRICT`,
 ...['round_announcement','appeal','appeal_decision','internal_notice'].flatMap(t=>[`CREATE TRIGGER ${t}_immutable BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT,'APPEAL_IMMUTABLE'); END`,`CREATE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT,'APPEAL_IMMUTABLE'); END`]),
 `CREATE TRIGGER eval_correction_immutable BEFORE UPDATE ON evaluation_correction_request WHEN OLD.closed_at IS NOT NULL OR NEW.closed_at IS NULL OR OLD.id<>NEW.id OR OLD.prior_approval_id<>NEW.prior_approval_id OR OLD.decision_id<>NEW.decision_id OR OLD.requested_by<>NEW.requested_by OR OLD.created_at<>NEW.created_at BEGIN SELECT RAISE(ABORT,'CORRECTION_IMMUTABLE'); END`,
 `CREATE TRIGGER eval_correction_no_delete BEFORE DELETE ON evaluation_correction_request BEGIN SELECT RAISE(ABORT,'CORRECTION_IMMUTABLE'); END`
 ],
 down:['DROP TABLE evaluation_correction_request','DROP TABLE internal_notice','DROP TABLE appeal_decision','DROP TABLE appeal','DROP TABLE round_announcement']
},{
 version:24,name:'conduct-review-ledger',
 up:[
 `CREATE TABLE conduct_event (id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL, category_id TEXT NOT NULL, team_id TEXT NOT NULL, epoch_id TEXT NOT NULL REFERENCES authority_epoch(id), rule_version_id TEXT NOT NULL REFERENCES rule_version(id), prior_event_id TEXT UNIQUE REFERENCES conduct_event(id), kind TEXT NOT NULL CHECK(kind IN('OBSERVATION','WARNING','COMMITTEE_DECISION','CORRECTION')), decision TEXT CHECK(decision IN('NO_ACTION','WARNING_CONFIRMED','DISQUALIFY','REINSTATE','REVIEW_REQUIRED')), reason_code TEXT NOT NULL, evidence_ref TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES user_account(id), occurred_at TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(season_id,category_id) REFERENCES category(season_id,id), FOREIGN KEY(season_id,team_id) REFERENCES team(season_id,id), CHECK((kind IN('COMMITTEE_DECISION','CORRECTION'))=(decision IS NOT NULL)), CHECK(kind<>'CORRECTION' OR prior_event_id IS NOT NULL)) STRICT`,
 `CREATE INDEX conduct_team_timeline ON conduct_event(team_id,created_at,id)`,
 `CREATE TRIGGER conduct_ref_scope BEFORE INSERT ON conduct_event WHEN NEW.prior_event_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM conduct_event e WHERE e.id=NEW.prior_event_id AND e.team_id=NEW.team_id AND e.season_id=NEW.season_id AND e.category_id=NEW.category_id AND e.rule_version_id=NEW.rule_version_id) BEGIN SELECT RAISE(ABORT,'CONDUCT_SCOPE'); END`,
 `CREATE TRIGGER conduct_immutable BEFORE UPDATE ON conduct_event BEGIN SELECT RAISE(ABORT,'CONDUCT_IMMUTABLE'); END`,
 `CREATE TRIGGER conduct_no_delete BEFORE DELETE ON conduct_event BEGIN SELECT RAISE(ABORT,'CONDUCT_IMMUTABLE'); END`
 ],
 down:['DROP TABLE conduct_event']
},{
 version:25,name:'result-snapshot-and-approval',
 up:[
 `CREATE TABLE result_snapshot (id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL, category_id TEXT NOT NULL, rule_version_id TEXT NOT NULL REFERENCES rule_version(id), epoch_id TEXT NOT NULL REFERENCES authority_epoch(id), revision INTEGER NOT NULL CHECK(revision>0), input_digest TEXT NOT NULL, manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)), projection_json TEXT NOT NULL CHECK(json_valid(projection_json)), review_json TEXT NOT NULL CHECK(json_valid(review_json)), prior_snapshot_id TEXT REFERENCES result_snapshot(id), created_by TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL, FOREIGN KEY(season_id,category_id) REFERENCES category(season_id,id), UNIQUE(season_id,category_id,revision)) STRICT`,
 `CREATE TABLE result_approval (id TEXT PRIMARY KEY NOT NULL, snapshot_id TEXT NOT NULL UNIQUE REFERENCES result_snapshot(id), approved_by TEXT NOT NULL REFERENCES user_account(id), privacy_ref TEXT NOT NULL, reason_code TEXT NOT NULL, approved_at TEXT NOT NULL) STRICT`,
 `CREATE TABLE result_closure (id TEXT PRIMARY KEY NOT NULL, approval_id TEXT NOT NULL UNIQUE REFERENCES result_approval(id), actor_id TEXT NOT NULL REFERENCES user_account(id), reason_code TEXT NOT NULL, closed_at TEXT NOT NULL) STRICT`,
 ...['result_snapshot','result_approval','result_closure'].flatMap(t=>[`CREATE TRIGGER ${t}_immutable BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT,'RESULT_IMMUTABLE'); END`,`CREATE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT,'RESULT_IMMUTABLE'); END`])
 ],
 down:['DROP TABLE result_closure','DROP TABLE result_approval','DROP TABLE result_snapshot']
},{
 version:26,name:'staged-public-result-release',
 up:[
 `CREATE TABLE result_publication (id TEXT PRIMARY KEY NOT NULL, snapshot_id TEXT NOT NULL UNIQUE REFERENCES result_snapshot(id), approval_id TEXT NOT NULL UNIQUE REFERENCES result_approval(id), release_digest TEXT NOT NULL, projection_json TEXT NOT NULL CHECK(json_valid(projection_json)), staged_by TEXT NOT NULL REFERENCES user_account(id), staged_at TEXT NOT NULL, synthetic_only INTEGER NOT NULL CHECK(synthetic_only=1)) STRICT`,
 `CREATE TRIGGER publication_immutable BEFORE UPDATE ON result_publication BEGIN SELECT RAISE(ABORT,'PUBLICATION_IMMUTABLE'); END`,
 `CREATE TRIGGER publication_no_delete BEFORE DELETE ON result_publication BEGIN SELECT RAISE(ABORT,'PUBLICATION_IMMUTABLE'); END`
 ],
 down:['DROP TABLE result_publication']
},{
 version:27,name:'authority-handoff-freeze-and-receipt',
 up:[
 'DROP TRIGGER judge_slot_scope',
 `CREATE TRIGGER judge_slot_scope BEFORE INSERT ON round_judge_assignment WHEN NOT EXISTS(
        SELECT 1 FROM round_attempt a JOIN round_task_link l ON l.round_id=a.round_id AND l.season_id=a.season_id AND l.category_id=a.category_id
        JOIN scoped_task t ON t.id=l.task_id AND t.kind='ROBOTICS' AND t.assigned_user_id=NEW.user_id
        WHERE a.id=NEW.attempt_id AND (a.state='PLANNED' OR EXISTS(SELECT 1 FROM write_guard WHERE id='handoff_restore')) AND l.task_id=NEW.task_id AND (NEW.role='SINGLE' OR EXISTS(SELECT 1 FROM round_slot rs WHERE rs.id=NEW.allowed_round_slot_id AND rs.round_id=a.round_id AND rs.slot=NEW.role)))
        BEGIN SELECT RAISE(ABORT,'JUDGE_SCOPE'); END`,
 'DROP TRIGGER camera_task_scope',
 `CREATE TRIGGER camera_task_scope BEFORE INSERT ON round_camera_assignment WHEN NOT EXISTS(
        SELECT 1 FROM round_attempt a JOIN round_task_link l ON l.round_id=a.round_id AND l.season_id=a.season_id AND l.category_id=a.category_id
        JOIN scoped_task t ON t.id=l.task_id AND t.kind='VOLUNTEER' AND t.assigned_user_id=NEW.user_id WHERE a.id=NEW.attempt_id AND (a.state='PLANNED' OR EXISTS(SELECT 1 FROM write_guard WHERE id='handoff_restore')) AND l.task_id=NEW.task_id)
        BEGIN SELECT RAISE(ABORT,'CAMERA_SCOPE'); END`,
 'DROP TRIGGER judge_card_scope',
 `CREATE TRIGGER judge_card_scope BEFORE INSERT ON judge_card WHEN NOT EXISTS(SELECT 1 FROM round_judge_assignment a WHERE a.id=NEW.assignment_id AND a.attempt_id=NEW.attempt_id AND (a.state='ACTIVE' OR EXISTS(SELECT 1 FROM write_guard WHERE id='handoff_restore'))) BEGIN SELECT RAISE(ABORT,'CARD_SCOPE'); END`,
 'DROP TRIGGER approval_scope',
 `CREATE TRIGGER approval_scope BEFORE INSERT ON round_approval WHEN NOT EXISTS(SELECT 1 FROM shared_match_rev m JOIN round_attempt a ON a.id=m.attempt_id WHERE m.id=NEW.match_id AND m.attempt_id=NEW.attempt_id AND m.input_digest=NEW.input_digest AND m.status='MATCHED' AND (a.state='ENDED' OR EXISTS(SELECT 1 FROM write_guard WHERE id='handoff_restore'))) BEGIN SELECT RAISE(ABORT,'APPROVAL_SCOPE'); END`,
 `CREATE TABLE authority_handoff (id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), prior_epoch_id TEXT NOT NULL UNIQUE REFERENCES authority_epoch(id), next_epoch_id TEXT NOT NULL UNIQUE, next_epoch_no INTEGER NOT NULL CHECK(next_epoch_no>1), source_authority TEXT NOT NULL CHECK(source_authority IN('LOCAL','CLOUD')), target_authority TEXT NOT NULL CHECK(target_authority IN('LOCAL','CLOUD')), decision_ref TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES user_account(id), frozen_at TEXT NOT NULL, CHECK(source_authority<>target_authority)) STRICT`,
 `CREATE TABLE handoff_receipt (handoff_id TEXT PRIMARY KEY NOT NULL REFERENCES authority_handoff(id), epoch_id TEXT NOT NULL UNIQUE REFERENCES authority_epoch(id), envelope_digest TEXT NOT NULL, accepted_at TEXT NOT NULL) STRICT`,
 `CREATE TRIGGER authority_cannot_reopen BEFORE UPDATE ON authority_epoch WHEN OLD.state='CLOSED' OR NEW.id<>OLD.id OR NEW.season_id<>OLD.season_id OR NEW.authority<>OLD.authority OR NEW.epoch_no<>OLD.epoch_no OR NEW.started_at<>OLD.started_at OR NEW.state<>'CLOSED' BEGIN SELECT RAISE(ABORT,'EPOCH_IMMUTABLE'); END`,
 `CREATE TRIGGER authority_no_delete BEFORE DELETE ON authority_epoch BEGIN SELECT RAISE(ABORT,'EPOCH_IMMUTABLE'); END`,
 ...['authority_handoff','handoff_receipt'].flatMap(t=>[`CREATE TRIGGER ${t}_immutable BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT,'HANDOFF_IMMUTABLE'); END`,`CREATE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT,'HANDOFF_IMMUTABLE'); END`])
 ],
 down:['DROP TRIGGER judge_slot_scope',`CREATE TRIGGER judge_slot_scope BEFORE INSERT ON round_judge_assignment WHEN NOT EXISTS(
        SELECT 1 FROM round_attempt a JOIN round_task_link l ON l.round_id=a.round_id AND l.season_id=a.season_id AND l.category_id=a.category_id
        JOIN scoped_task t ON t.id=l.task_id AND t.kind='ROBOTICS' AND t.assigned_user_id=NEW.user_id
        WHERE a.id=NEW.attempt_id AND a.state='PLANNED' AND l.task_id=NEW.task_id AND (NEW.role='SINGLE' OR EXISTS(SELECT 1 FROM round_slot rs WHERE rs.id=NEW.allowed_round_slot_id AND rs.round_id=a.round_id AND rs.slot=NEW.role)))
        BEGIN SELECT RAISE(ABORT,'JUDGE_SCOPE'); END`,'DROP TRIGGER camera_task_scope',`CREATE TRIGGER camera_task_scope BEFORE INSERT ON round_camera_assignment WHEN NOT EXISTS(
        SELECT 1 FROM round_attempt a JOIN round_task_link l ON l.round_id=a.round_id AND l.season_id=a.season_id AND l.category_id=a.category_id
        JOIN scoped_task t ON t.id=l.task_id AND t.kind='VOLUNTEER' AND t.assigned_user_id=NEW.user_id WHERE a.id=NEW.attempt_id AND a.state='PLANNED' AND l.task_id=NEW.task_id)
        BEGIN SELECT RAISE(ABORT,'CAMERA_SCOPE'); END`,'DROP TRIGGER judge_card_scope',`CREATE TRIGGER judge_card_scope BEFORE INSERT ON judge_card WHEN NOT EXISTS(SELECT 1 FROM round_judge_assignment a WHERE a.id=NEW.assignment_id AND a.attempt_id=NEW.attempt_id AND a.state='ACTIVE') BEGIN SELECT RAISE(ABORT,'CARD_SCOPE'); END`,'DROP TRIGGER approval_scope',`CREATE TRIGGER approval_scope BEFORE INSERT ON round_approval WHEN NOT EXISTS(SELECT 1 FROM shared_match_rev m JOIN round_attempt a ON a.id=m.attempt_id WHERE m.id=NEW.match_id AND m.attempt_id=NEW.attempt_id AND m.input_digest=NEW.input_digest AND m.status='MATCHED' AND a.state='ENDED') BEGIN SELECT RAISE(ABORT,'APPROVAL_SCOPE'); END`,'DROP TRIGGER authority_cannot_reopen','DROP TRIGGER authority_no_delete','DROP TABLE handoff_receipt','DROP TABLE authority_handoff']
},{
 version:28,name:'signed-public-projection-replica',
 up:[
 `CREATE TABLE public_replica (id TEXT PRIMARY KEY NOT NULL, season_key TEXT NOT NULL, category_key TEXT NOT NULL, source_epoch_no INTEGER NOT NULL CHECK(source_epoch_no>0), revision INTEGER NOT NULL CHECK(revision>0), release_digest TEXT NOT NULL, projection_json TEXT NOT NULL CHECK(json_valid(projection_json)), updated_at TEXT NOT NULL, received_at TEXT NOT NULL, UNIQUE(season_key,category_key,revision)) STRICT`,
 `CREATE TRIGGER replica_immutable BEFORE UPDATE ON public_replica BEGIN SELECT RAISE(ABORT,'REPLICA_IMMUTABLE'); END`,
 `CREATE TRIGGER replica_no_delete BEFORE DELETE ON public_replica BEGIN SELECT RAISE(ABORT,'REPLICA_IMMUTABLE'); END`
 ],
 down:['DROP TABLE public_replica']
},{
 version:29,name:'signed-paper-manifests',
 up:[
 `CREATE TABLE paper_manifest (id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL, attempt_id TEXT NOT NULL REFERENCES round_attempt(id), assignment_id TEXT NOT NULL REFERENCES round_judge_assignment(id), epoch_id TEXT NOT NULL REFERENCES authority_epoch(id), rule_version_id TEXT NOT NULL REFERENCES rule_version(id), draw_id TEXT NOT NULL REFERENCES draw(id), expected_card_revision INTEGER NOT NULL CHECK(expected_card_revision>=0), print_revision INTEGER NOT NULL CHECK(print_revision>0), template_version TEXT NOT NULL, page_count INTEGER NOT NULL CHECK(page_count>0), digest TEXT NOT NULL, issued_by TEXT NOT NULL REFERENCES user_account(id), issued_at TEXT NOT NULL, UNIQUE(assignment_id,print_revision)) STRICT`,
 `CREATE TABLE paper_page (id TEXT PRIMARY KEY NOT NULL, manifest_id TEXT NOT NULL REFERENCES paper_manifest(id), page_no INTEGER NOT NULL CHECK(page_no>0), kind TEXT NOT NULL, layout_json TEXT NOT NULL CHECK(json_valid(layout_json)), qr_token TEXT NOT NULL UNIQUE, UNIQUE(manifest_id,page_no)) STRICT`,
 ...['paper_manifest','paper_page'].flatMap(t=>[`CREATE TRIGGER ${t}_immutable BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT,'PAPER_IMMUTABLE'); END`,`CREATE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT,'PAPER_IMMUTABLE'); END`])
 ],
 down:['DROP TABLE paper_page','DROP TABLE paper_manifest']
},{
 version:30,name:'paper-review-scope-and-scan-evidence',
 up:[
 `CREATE TABLE paper_review_scope (task_id TEXT PRIMARY KEY NOT NULL REFERENCES scoped_task(id), manifest_id TEXT NOT NULL REFERENCES paper_manifest(id)) STRICT`,
 `CREATE TABLE paper_scan (id TEXT PRIMARY KEY NOT NULL, page_id TEXT NOT NULL REFERENCES paper_page(id), scan_hash TEXT NOT NULL, extracted_json TEXT NOT NULL CHECK(json_valid(extracted_json)), evidence_ref TEXT NOT NULL, reviewer_id TEXT NOT NULL REFERENCES user_account(id), scanned_at TEXT NOT NULL, UNIQUE(page_id,scan_hash)) STRICT`,
 `CREATE TRIGGER paper_scan_immutable BEFORE UPDATE ON paper_scan BEGIN SELECT RAISE(ABORT,'SCAN_IMMUTABLE'); END`,
 `CREATE TRIGGER paper_scan_no_delete BEFORE DELETE ON paper_scan BEGIN SELECT RAISE(ABORT,'SCAN_IMMUTABLE'); END`
 ],
 down:['DROP TABLE paper_scan','DROP TABLE paper_review_scope']
},{
 version:31,name:'independent-paper-review-and-card-commit',
 up:[
 `CREATE TABLE paper_review (id TEXT PRIMARY KEY NOT NULL, manifest_id TEXT NOT NULL REFERENCES paper_manifest(id), task_id TEXT NOT NULL REFERENCES scoped_task(id), reviewer_id TEXT NOT NULL REFERENCES user_account(id), revision INTEGER NOT NULL CHECK(revision>0), scan_ids_json TEXT NOT NULL CHECK(json_valid(scan_ids_json)), payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), digest TEXT NOT NULL, reason_code TEXT NOT NULL, reviewed_at TEXT NOT NULL, UNIQUE(manifest_id,reviewer_id,revision)) STRICT`,
 `CREATE TABLE paper_commit (manifest_id TEXT PRIMARY KEY NOT NULL REFERENCES paper_manifest(id), review_a_id TEXT NOT NULL REFERENCES paper_review(id), review_b_id TEXT NOT NULL REFERENCES paper_review(id), card_revision_id TEXT NOT NULL UNIQUE REFERENCES judge_card_rev(id), committed_by TEXT NOT NULL REFERENCES user_account(id), committed_at TEXT NOT NULL, CHECK(review_a_id<>review_b_id)) STRICT`,
 ...['paper_review','paper_commit'].flatMap(t=>[`CREATE TRIGGER ${t}_immutable BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT,'PAPER_REVIEW_IMMUTABLE'); END`,`CREATE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT,'PAPER_REVIEW_IMMUTABLE'); END`])
 ],
 down:['DROP TABLE paper_commit','DROP TABLE paper_review']
},{
 version:32,name:'volunteer-requests-shifts-and-tasks',
 up:[
 `CREATE TABLE volunteer_application (id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), source_ref TEXT NOT NULL, fingerprint TEXT NOT NULL, encrypted_payload TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL, UNIQUE(season_id,source_ref)) STRICT`,
 `CREATE TABLE volunteer_review (id TEXT PRIMARY KEY NOT NULL, application_id TEXT NOT NULL REFERENCES volunteer_application(id), revision INTEGER NOT NULL CHECK(revision>0), decision TEXT NOT NULL CHECK(decision IN('ACCEPTED','REJECTED','REVIEW_REQUIRED')), user_id TEXT REFERENCES user_account(id), reviewer_id TEXT NOT NULL REFERENCES user_account(id), reason_code TEXT NOT NULL, created_at TEXT NOT NULL, CHECK((decision='ACCEPTED')=(user_id IS NOT NULL)), UNIQUE(application_id,revision)) STRICT`,
 `CREATE TABLE volunteer_shift (id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL, label TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL CHECK(ends_at>starts_at), created_by TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL, FOREIGN KEY(season_id,category_id) REFERENCES category(season_id,id)) STRICT`,
 `CREATE TABLE volunteer_assignment (id TEXT PRIMARY KEY NOT NULL, application_id TEXT NOT NULL REFERENCES volunteer_application(id), accepted_review_id TEXT NOT NULL REFERENCES volunteer_review(id), shift_id TEXT NOT NULL REFERENCES volunteer_shift(id), user_id TEXT NOT NULL REFERENCES user_account(id), task_id TEXT NOT NULL UNIQUE REFERENCES scoped_task(id), grant_id TEXT NOT NULL UNIQUE REFERENCES role_assignment(id), task_label TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL, UNIQUE(application_id,shift_id)) STRICT`,
 `CREATE TABLE volunteer_event (id TEXT PRIMARY KEY NOT NULL, assignment_id TEXT NOT NULL REFERENCES volunteer_assignment(id), revision INTEGER NOT NULL CHECK(revision>0), kind TEXT NOT NULL CHECK(kind IN('CHECKED_IN','COMPLETED','CANCELLED')), actor_id TEXT NOT NULL REFERENCES user_account(id), recorded_at TEXT NOT NULL, UNIQUE(assignment_id,revision)) STRICT`,
 ...['volunteer_application','volunteer_review','volunteer_shift','volunteer_assignment','volunteer_event'].flatMap(t=>[`CREATE TRIGGER ${t}_immutable BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT,'VOLUNTEER_IMMUTABLE'); END`,`CREATE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT,'VOLUNTEER_IMMUTABLE'); END`])
 ],
 down:['DROP TABLE volunteer_event','DROP TABLE volunteer_assignment','DROP TABLE volunteer_shift','DROP TABLE volunteer_review','DROP TABLE volunteer_application']
},{
 version:33,name:'independent-skills-attempt-entry',
 up:[
 `CREATE TABLE skills_entry (id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL, team_id TEXT NOT NULL REFERENCES team(id), round_id TEXT NOT NULL UNIQUE REFERENCES round(id), attempt_no INTEGER NOT NULL CHECK(attempt_no IN(1,2)), rule_version_id TEXT NOT NULL REFERENCES rule_version(id), epoch_id TEXT NOT NULL REFERENCES authority_epoch(id), created_by TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL, FOREIGN KEY(season_id,category_id) REFERENCES category(season_id,id), UNIQUE(team_id,attempt_no)) STRICT`,
 `CREATE TRIGGER skills_entry_scope BEFORE INSERT ON skills_entry WHEN NOT EXISTS(SELECT 1 FROM round r JOIN round_slot s ON s.round_id=r.id JOIN team t ON t.id=s.team_id WHERE r.id=NEW.round_id AND r.kind='SKILLS' AND s.slot='SOLO' AND s.count_in_ranking=0 AND s.team_id=NEW.team_id AND r.season_id=NEW.season_id AND r.category_id=NEW.category_id AND t.category_id=NEW.category_id) BEGIN SELECT RAISE(ABORT,'SKILLS_SCOPE'); END`,
 `CREATE TRIGGER skills_entry_immutable BEFORE UPDATE ON skills_entry BEGIN SELECT RAISE(ABORT,'SKILLS_IMMUTABLE'); END`,
 `CREATE TRIGGER skills_entry_no_delete BEFORE DELETE ON skills_entry BEGIN SELECT RAISE(ABORT,'SKILLS_IMMUTABLE'); END`,
 `CREATE TRIGGER counted_skills_forbidden BEFORE INSERT ON round_slot WHEN NEW.count_in_ranking<>0 AND EXISTS(SELECT 1 FROM round WHERE id=NEW.round_id AND kind='SKILLS') BEGIN SELECT RAISE(ABORT,'SKILLS_NOT_GENERAL'); END`,
 `CREATE TRIGGER counted_skills_update_forbidden BEFORE UPDATE ON round_slot WHEN NEW.count_in_ranking<>0 AND EXISTS(SELECT 1 FROM round WHERE id=NEW.round_id AND kind='SKILLS') BEGIN SELECT RAISE(ABORT,'SKILLS_NOT_GENERAL'); END`
 ],
 down:['DROP TRIGGER counted_skills_update_forbidden','DROP TRIGGER counted_skills_forbidden','DROP TABLE skills_entry']
},{
 version:34,name:'certificate-batches-and-private-approval',
 up:[
 `CREATE TABLE certificate_batch (id TEXT PRIMARY KEY NOT NULL, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL, epoch_id TEXT NOT NULL REFERENCES authority_epoch(id), approval_id TEXT NOT NULL REFERENCES result_approval(id), kind TEXT NOT NULL CHECK(kind IN('PARTICIPATION','AWARDS','VOLUNTEER')), template_version TEXT NOT NULL, input_digest TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL, FOREIGN KEY(season_id,category_id) REFERENCES category(season_id,id)) STRICT`,
 `CREATE TABLE certificate_entry (id TEXT PRIMARY KEY NOT NULL, batch_id TEXT NOT NULL REFERENCES certificate_batch(id), recipient_key TEXT NOT NULL, encrypted_payload TEXT NOT NULL, UNIQUE(batch_id,recipient_key)) STRICT`,
 `CREATE TABLE certificate_approval (id TEXT PRIMARY KEY NOT NULL, batch_id TEXT NOT NULL UNIQUE REFERENCES certificate_batch(id), privacy_ref TEXT NOT NULL, approved_by TEXT NOT NULL REFERENCES user_account(id), approved_at TEXT NOT NULL) STRICT`,
 ...['certificate_batch','certificate_entry','certificate_approval'].flatMap(t=>[`CREATE TRIGGER ${t}_immutable BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT,'CERTIFICATE_IMMUTABLE'); END`,`CREATE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT,'CERTIFICATE_IMMUTABLE'); END`])
 ],
 down:['DROP TABLE certificate_approval','DROP TABLE certificate_entry','DROP TABLE certificate_batch']
},{
 version:35,name:'manual-round-timing-events',
 up:[
 `CREATE TABLE round_timing_event (
   id TEXT PRIMARY KEY NOT NULL, attempt_id TEXT NOT NULL REFERENCES round_attempt(id), epoch_id TEXT NOT NULL REFERENCES authority_epoch(id),
   actor_id TEXT NOT NULL REFERENCES user_account(id), kind TEXT NOT NULL CHECK(kind IN('START','END')),
   occurred_at TEXT NOT NULL, duration_ms INTEGER NOT NULL CHECK(duration_ms IN(150000,240000)), UNIQUE(attempt_id,kind)
 ) STRICT`,
 `CREATE TRIGGER round_timing_event_immutable BEFORE UPDATE ON round_timing_event BEGIN SELECT RAISE(ABORT,'ROUND_TIMING_IMMUTABLE'); END`,
 `CREATE TRIGGER round_timing_event_no_delete BEFORE DELETE ON round_timing_event BEGIN SELECT RAISE(ABORT,'ROUND_TIMING_IMMUTABLE'); END`
 ],
 down:['DROP TABLE round_timing_event']
},{
 version:36,name:'explicit-competition-round-group',
 up:[
 `CREATE TABLE competition_round_group (
    round_id TEXT PRIMARY KEY NOT NULL REFERENCES round(id),
    wave INTEGER NOT NULL CHECK(wave BETWEEN 1 AND 4)
 ) STRICT`
 ],
 down:['DROP TABLE competition_round_group']
},{
 version:37,name:'season-staff-directory',
 up:[
 `CREATE TABLE staff_profile (
    season_id TEXT NOT NULL REFERENCES season(id), user_id TEXT NOT NULL REFERENCES user_account(id),
    display_name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN('STAFF','JUDGE','VOLUNTEER')),
    created_at TEXT NOT NULL, PRIMARY KEY(season_id,user_id)
 ) STRICT`
 ],
 down:['DROP TABLE staff_profile']
},{
 version:38,name:'private-product-evidence',
 up:[
 `CREATE TABLE private_product_evidence (
    file_id TEXT PRIMARY KEY REFERENCES file_ref(id), season_id TEXT NOT NULL REFERENCES season(id),
    team_id TEXT NOT NULL REFERENCES team(id), purpose TEXT NOT NULL CHECK(purpose IN('ROSTER','CONSENT','RECEIPT','DELIVERY','APPEAL','APPEAL_DECISION')),
    encrypted_pdf TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL
 ) STRICT`,
 `CREATE INDEX product_evidence_team ON private_product_evidence(season_id,team_id,purpose)`,
 `CREATE TABLE roster_review_evidence (
    review_id TEXT PRIMARY KEY REFERENCES roster_review(id), file_id TEXT NOT NULL REFERENCES private_product_evidence(file_id)
 ) STRICT`,
 `CREATE TRIGGER private_product_evidence_immutable BEFORE UPDATE ON private_product_evidence BEGIN SELECT RAISE(ABORT,'IMMUTABLE_EVIDENCE'); END`,
 `CREATE TRIGGER roster_review_evidence_immutable BEFORE UPDATE ON roster_review_evidence BEGIN SELECT RAISE(ABORT,'IMMUTABLE_EVIDENCE'); END`
 ],
 down:['DROP TABLE roster_review_evidence','DROP TABLE private_product_evidence']
},{
 version:39,name:'product-schedule-draft-revisions',
 up:[
 `CREATE TABLE product_schedule_draft (
  proposal_id TEXT PRIMARY KEY REFERENCES schedule_proposal(id), season_id TEXT NOT NULL REFERENCES season(id),
  revision INTEGER NOT NULL CHECK(revision>0), roster_digest TEXT NOT NULL, rest_ms INTEGER NOT NULL CHECK(rest_ms>=0),
  unresolved_count INTEGER NOT NULL, unpaired_count INTEGER NOT NULL, windows_json TEXT NOT NULL CHECK(json_valid(windows_json)),
  actor_id TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL
 ) STRICT`,
 `CREATE TABLE product_schedule_edit (
  id TEXT PRIMARY KEY, proposal_id TEXT NOT NULL REFERENCES product_schedule_draft(proposal_id), round_id TEXT NOT NULL REFERENCES round(id),
  revision INTEGER NOT NULL, previous_resource TEXT NOT NULL, previous_start TEXT NOT NULL, previous_end TEXT NOT NULL,
  next_resource TEXT NOT NULL, next_start TEXT NOT NULL, next_end TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL
 ) STRICT`
 ],
 down:['DROP TABLE product_schedule_edit','DROP TABLE product_schedule_draft']
},{
 version:40,name:'product-skills-reservations',
 up:[
 `CREATE TABLE product_skills_reservation (
   slot_id TEXT PRIMARY KEY REFERENCES schedule_slot(id), season_id TEXT NOT NULL REFERENCES season(id),
   category_id TEXT NOT NULL REFERENCES category(id), team_id TEXT NOT NULL REFERENCES team(id),
   actor_id TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL
 ) STRICT`,
 `CREATE TRIGGER product_skills_reservation_immutable BEFORE UPDATE ON product_skills_reservation BEGIN SELECT RAISE(ABORT,'IMMUTABLE_SKILLS_RESERVATION'); END`
 ],
 down:['DROP TABLE product_skills_reservation']
},{
 version:41,name:'product-withdrawals-and-support',
 up:[
 `CREATE TABLE team_withdrawal (
   id TEXT PRIMARY KEY, season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL REFERENCES category(id),
   team_id TEXT NOT NULL UNIQUE REFERENCES team(id), file_id TEXT NOT NULL REFERENCES private_product_evidence(file_id),
   previous_revision INTEGER NOT NULL, actor_id TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL
 ) STRICT`,
 `CREATE TABLE support_reservation (
   proposal_id TEXT PRIMARY KEY REFERENCES schedule_proposal(id), season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL REFERENCES category(id),
   round_id TEXT NOT NULL UNIQUE REFERENCES round(id), needing_id TEXT NOT NULL REFERENCES team(id), helper_id TEXT NOT NULL REFERENCES team(id),
   rest_ms INTEGER NOT NULL CHECK(rest_ms>=0), actor_id TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL
 ) STRICT`,
 `CREATE TRIGGER team_withdrawal_immutable BEFORE UPDATE ON team_withdrawal BEGIN SELECT RAISE(ABORT,'WITHDRAWAL_IMMUTABLE'); END`,
 `CREATE TRIGGER support_reservation_immutable BEFORE UPDATE ON support_reservation BEGIN SELECT RAISE(ABORT,'SUPPORT_IMMUTABLE'); END`
 ],
 down:['DROP TABLE support_reservation','DROP TABLE team_withdrawal']
},{
 version:42,name:'product-solo-shared-draw-tie-breaks',
 up:[
 `CREATE TABLE tie_break_batch (
   id TEXT PRIMARY KEY, proposal_id TEXT NOT NULL UNIQUE REFERENCES schedule_proposal(id), season_id TEXT NOT NULL REFERENCES season(id),
   category_id TEXT NOT NULL REFERENCES category(id), rule_version_id TEXT NOT NULL REFERENCES rule_version(id), group_key TEXT NOT NULL,
   parent_id TEXT REFERENCES tie_break_batch(id), rest_ms INTEGER NOT NULL CHECK(rest_ms>=0), actor_id TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL
 ) STRICT`,
 `CREATE TABLE tie_break_entry (
   batch_id TEXT NOT NULL REFERENCES tie_break_batch(id), round_id TEXT NOT NULL UNIQUE REFERENCES round(id),
   team_id TEXT NOT NULL REFERENCES team(id), PRIMARY KEY(batch_id,team_id)
 ) STRICT`,
 `CREATE TABLE tie_break_draw (
   batch_id TEXT PRIMARY KEY REFERENCES tie_break_batch(id), layout_id TEXT NOT NULL REFERENCES field_layout(id),
   positions_digest TEXT NOT NULL, pieces_json TEXT NOT NULL CHECK(json_valid(pieces_json)),created_at TEXT NOT NULL
 ) STRICT`,
 `CREATE TRIGGER tie_break_batch_immutable BEFORE UPDATE ON tie_break_batch BEGIN SELECT RAISE(ABORT,'TIE_BREAK_IMMUTABLE'); END`,
 `CREATE TRIGGER tie_break_entry_immutable BEFORE UPDATE ON tie_break_entry BEGIN SELECT RAISE(ABORT,'TIE_BREAK_IMMUTABLE'); END`,
 `CREATE TRIGGER tie_break_draw_immutable BEFORE UPDATE ON tie_break_draw BEGIN SELECT RAISE(ABORT,'TIE_BREAK_IMMUTABLE'); END`,
 `CREATE TRIGGER tie_break_not_counted BEFORE INSERT ON round_slot WHEN NEW.count_in_ranking<>0 AND EXISTS(SELECT 1 FROM round WHERE id=NEW.round_id AND kind='TIE_BREAK') BEGIN SELECT RAISE(ABORT,'TIE_BREAK_NOT_GENERAL'); END`,
 `CREATE TRIGGER tie_break_not_counted_update BEFORE UPDATE ON round_slot WHEN NEW.count_in_ranking<>0 AND EXISTS(SELECT 1 FROM round WHERE id=NEW.round_id AND kind='TIE_BREAK') BEGIN SELECT RAISE(ABORT,'TIE_BREAK_NOT_GENERAL'); END`
 ],
 down:['DROP TRIGGER tie_break_not_counted_update','DROP TRIGGER tie_break_not_counted','DROP TABLE tie_break_draw','DROP TABLE tie_break_entry','DROP TABLE tie_break_batch']
},{
 version:43,name:'product-season-configuration-decisions',
 up:[
 `CREATE TABLE product_milestone_decision (
  milestone_id TEXT PRIMARY KEY REFERENCES milestone(id), actor_id TEXT NOT NULL REFERENCES user_account(id),
  decision_ref TEXT NOT NULL, created_at TEXT NOT NULL
 ) STRICT`,
 `CREATE TABLE product_event_date_decision (
  id TEXT PRIMARY KEY, season_id TEXT NOT NULL REFERENCES season(id), revision INTEGER NOT NULL,
  day1 TEXT NOT NULL, day2 TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES user_account(id),
  decision_ref TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(season_id,revision)
 ) STRICT`,
 `CREATE TABLE product_rule_proposal (
  rule_id TEXT PRIMARY KEY REFERENCES rule_version(id), season_id TEXT NOT NULL REFERENCES season(id),
  base_rule_id TEXT NOT NULL REFERENCES rule_version(id), proposer_id TEXT NOT NULL REFERENCES user_account(id),
  decision_ref TEXT NOT NULL, created_at TEXT NOT NULL
 ) STRICT`,
 `CREATE TRIGGER product_milestone_immutable BEFORE UPDATE ON milestone WHEN EXISTS(SELECT 1 FROM product_milestone_decision d WHERE d.milestone_id=OLD.id) BEGIN SELECT RAISE(ABORT,'MILESTONE_IMMUTABLE'); END`,
 `CREATE TRIGGER product_milestone_no_delete BEFORE DELETE ON milestone WHEN EXISTS(SELECT 1 FROM product_milestone_decision d WHERE d.milestone_id=OLD.id) BEGIN SELECT RAISE(ABORT,'MILESTONE_IMMUTABLE'); END`,
 `CREATE TRIGGER product_milestone_decision_immutable BEFORE UPDATE ON product_milestone_decision BEGIN SELECT RAISE(ABORT,'DECISION_IMMUTABLE'); END`,
 `CREATE TRIGGER product_rule_proposal_immutable BEFORE UPDATE ON product_rule_proposal BEGIN SELECT RAISE(ABORT,'DECISION_IMMUTABLE'); END`
 ],
 down:['DROP TABLE product_event_date_decision','DROP TRIGGER product_rule_proposal_immutable','DROP TRIGGER product_milestone_decision_immutable','DROP TRIGGER product_milestone_no_delete','DROP TRIGGER product_milestone_immutable','DROP TABLE product_rule_proposal','DROP TABLE product_milestone_decision']
},{
 version:44,name:'product-committee-final-decisions',
 up:[
 `CREATE TABLE product_committee_proposal (
   id TEXT PRIMARY KEY, season_id TEXT NOT NULL REFERENCES season(id),category_id TEXT NOT NULL,
   rule_version_id TEXT NOT NULL REFERENCES rule_version(id), kind TEXT NOT NULL CHECK(kind IN('TIES','ALLOCATION')),
   basis TEXT NOT NULL, payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), decision_ref TEXT NOT NULL,
   proposer_id TEXT NOT NULL REFERENCES user_account(id), created_at TEXT NOT NULL,
   FOREIGN KEY(season_id,category_id) REFERENCES category(season_id,id)
 ) STRICT`,
 `CREATE TABLE product_committee_approval (
   proposal_id TEXT PRIMARY KEY REFERENCES product_committee_proposal(id), season_id TEXT NOT NULL REFERENCES season(id), category_id TEXT NOT NULL,
   rule_version_id TEXT NOT NULL REFERENCES rule_version(id), kind TEXT NOT NULL, basis TEXT NOT NULL,
   approver_id TEXT NOT NULL REFERENCES user_account(id), approved_at TEXT NOT NULL,
   UNIQUE(season_id,category_id,rule_version_id,kind,basis)
 ) STRICT`,
 `CREATE TRIGGER committee_approval_scope BEFORE INSERT ON product_committee_approval WHEN NOT EXISTS(
  SELECT 1 FROM product_committee_proposal p WHERE p.id=NEW.proposal_id AND p.season_id=NEW.season_id AND p.category_id=NEW.category_id AND p.rule_version_id=NEW.rule_version_id AND p.kind=NEW.kind AND p.basis=NEW.basis AND p.proposer_id<>NEW.approver_id
 ) BEGIN SELECT RAISE(ABORT,'COMMITTEE_APPROVAL_SCOPE'); END`,
 `CREATE TRIGGER committee_proposal_immutable BEFORE UPDATE ON product_committee_proposal BEGIN SELECT RAISE(ABORT,'DECISION_IMMUTABLE'); END`,
 `CREATE TRIGGER committee_proposal_no_delete BEFORE DELETE ON product_committee_proposal BEGIN SELECT RAISE(ABORT,'DECISION_IMMUTABLE'); END`,
 `CREATE TRIGGER committee_approval_immutable BEFORE UPDATE ON product_committee_approval BEGIN SELECT RAISE(ABORT,'DECISION_IMMUTABLE'); END`,
 `CREATE TRIGGER committee_approval_no_delete BEFORE DELETE ON product_committee_approval BEGIN SELECT RAISE(ABORT,'DECISION_IMMUTABLE'); END`
 ],
 down:['DROP TRIGGER committee_approval_no_delete','DROP TRIGGER committee_approval_immutable','DROP TRIGGER committee_proposal_no_delete','DROP TRIGGER committee_proposal_immutable','DROP TRIGGER committee_approval_scope','DROP TABLE product_committee_approval','DROP TABLE product_committee_proposal']
}];
const ledger = `CREATE TABLE IF NOT EXISTS schema_migration (
  version INTEGER PRIMARY KEY NOT NULL, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL
) STRICT`;
async function checksum(m: Migration) {
  const data=new TextEncoder().encode(JSON.stringify([m.version,m.name,m.up,m.down]));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), b=>b.toString(16).padStart(2,'0')).join('');
}
/** Exclusive maintenance: initialize/migrate before starting service; never from HTTP. */
export async function migrate(db: Database, now = new Date().toISOString()): Promise<number> {
  await db.batch([stmt(ledger)]);
  const rows = await db.query<{version:number;name:string;checksum:string}>(stmt('SELECT version,name,checksum FROM schema_migration ORDER BY version'));
  for(let i=0;i<rows.length;i++){
    const m=migrations[i],row=rows[i];
    if(!m || !row || m.version!==row.version || m.name!==row.name || await checksum(m)!==row.checksum)
      throw new Error('MIGRATION_HISTORY_MISMATCH');
  }
  for(const m of migrations.slice(rows.length)){
    await db.batch([...m.up.map(sql=>stmt(sql)),stmt('INSERT INTO schema_migration(version,name,checksum,applied_at) VALUES (?,?,?,?)',m.version,m.name,await checksum(m),now)]);
  }
  return migrations.at(-1)?.version ?? 0;
}
/** Destructive rollback exclusively for an explicitly supplied isolated test DB. */
export async function rollbackSynthetic(db: Database, version: number, acknowledgment: 'DISPOSABLE_SYNTHETIC_DATABASE') {
  if(acknowledgment!=='DISPOSABLE_SYNTHETIC_DATABASE') throw new Error('ROLLBACK_REFUSED');
  const applied=await db.query<{version:number;name:string;checksum:string}>(stmt('SELECT version,name,checksum FROM schema_migration ORDER BY version DESC LIMIT 1'));
  const head=applied[0],m=migrations.find(x=>x.version===version);
  if(!m || !head || head.version!==version || head.name!==m.name || head.checksum!==await checksum(m)) throw new Error('ROLLBACK_VERSION_MISMATCH');
  await db.batch([...m.down.map(sql=>stmt(sql)),stmt('DELETE FROM schema_migration WHERE version=?',version)]);
}
