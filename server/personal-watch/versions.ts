import {db,one,exec,id,now} from '../db';
import {rulesSchema,type Rules,stableSignalId,signalValidUntil} from './rules';

export const evaluatorVersion='pullback-close/2';
db.exec(`CREATE TABLE IF NOT EXISTS personal_watch_versions(
 id TEXT PRIMARY KEY,watch TEXT NOT NULL REFERENCES personal_watches(id) ON DELETE CASCADE,
 rules TEXT NOT NULL,until_day TEXT NOT NULL,capital REAL,created_at TEXT NOT NULL,
 origin TEXT NOT NULL, evaluator TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS watch_version_history ON personal_watch_versions(watch,created_at);
 CREATE TABLE IF NOT EXISTS personal_watch_checks(
 watch TEXT NOT NULL REFERENCES personal_watches(id) ON DELETE CASCADE,
 version TEXT NOT NULL REFERENCES personal_watch_versions(id) ON DELETE CASCADE,
 day TEXT NOT NULL,at TEXT NOT NULL,state TEXT NOT NULL,reason TEXT NOT NULL,
 PRIMARY KEY(version,at));
 CREATE TABLE IF NOT EXISTS personal_watch_signals(
 id TEXT PRIMARY KEY,version TEXT NOT NULL REFERENCES personal_watch_versions(id) ON DELETE CASCADE,
 watch TEXT NOT NULL REFERENCES personal_watches(id) ON DELETE CASCADE,day TEXT NOT NULL,
 kind TEXT NOT NULL,at TEXT NOT NULL,valid_until TEXT NOT NULL,reason TEXT NOT NULL,snapshot TEXT NOT NULL,
 UNIQUE(version,day,kind));
 CREATE VIEW IF NOT EXISTS personal_watch_days AS
 SELECT watch,version,day,first_at,at AS last_at,state,reason,checks FROM
 (SELECT *,min(at) OVER g AS first_at,count(*) OVER g AS checks,
 row_number() OVER(PARTITION BY watch,version,day ORDER BY at DESC) AS recency
 FROM personal_watch_checks WINDOW g AS (PARTITION BY watch,version,day)) WHERE recency=1;`);

export type WatchVersion={id:string;watch:string;rules:Rules;untilDay:string;capital:number|null;createdAt:string;evaluator:string};
type Stored=Omit<WatchVersion,'rules'> & {rules:string};
const versionColumns='id,watch,rules,until_day AS untilDay,capital,created_at AS createdAt,evaluator';
function decode(row?:Stored):WatchVersion|null{
 return row?{...row,rules:rulesSchema.parse(JSON.parse(row.rules))}:null;
}
export function readWatchVersion(versionId:string){
 return decode(one<Stored>('SELECT '+versionColumns+' FROM personal_watch_versions WHERE id=?',versionId));
}
export function currentWatchVersion(watch:string){
 return decode(one<Stored>('SELECT '+versionColumns+' FROM personal_watch_versions WHERE watch=? ORDER BY rowid DESC LIMIT 1',watch));
}
// Call inside activation transaction. Old plans are captured only from their first new check.
export function freezeWatchVersion(watch:string,rules:Rules,untilDay:string,capital:number|null,origin:'activated'|'legacy'){
 const versionId='V-'+id();
 exec('INSERT INTO personal_watch_versions VALUES(?,?,?,?,?,?,?,?)',versionId,watch,JSON.stringify(rulesSchema.parse(rules)),untilDay,capital,now(),origin,evaluatorVersion);
 return readWatchVersion(versionId)!;
}
export function recordWatchCheck(v:WatchVersion,day:string,at:string,state:string,reason:string){
 exec('INSERT OR IGNORE INTO personal_watch_checks VALUES(?,?,?,?,?,?)',v.watch,v.id,day,new Date(at).toISOString(),state,reason);
}
export function recordWatchSignal(v:WatchVersion,day:string,kind:string,at:string,reason:string,snapshot:unknown){
 const signalId=stableSignalId(v.id,day,kind),validUntil=signalValidUntil(at);
 const row=exec('INSERT OR IGNORE INTO personal_watch_signals VALUES(?,?,?,?,?,?,?,?,?)',signalId,v.id,v.watch,day,kind,new Date(at).toISOString(),validUntil,reason,JSON.stringify(snapshot));
 return {id:signalId,validUntil,inserted:row.changes===1};
}
