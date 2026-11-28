import type {NativeCardContent,NativeControlInput,NativeQueueItem,NativeReviewInput} from '../../../packages/shared/src/native-fsrs';
import type {Closeness,FlashcardAppealDecision,FlashcardAppealTurn,RatingSource} from '../../../packages/shared/src/flashcard-grade';

export const FLASHCARD_DRAFT_KEY='sei.native-flashcards.draft.v1';
export type PendingFlashcardWrite=
  |{kind:'review';request:NativeReviewInput}
  |{kind:'control';request:NativeControlInput};
export type FlashcardCheck=
  |{closeness:Closeness|'empty';source:RatingSource;explanation:string|null;suggestedRating:1|2|3|4;model?:string|null}
  |{fallback:true;reason:string};
export type FlashcardDraftAppeal={
  originalCloseness:Closeness;
  originalExplanation:string|null;
  originalSuggestedRating:1|2|3|4;
  turns:FlashcardAppealTurn[];
  decision:FlashcardAppealDecision|null;
  finalCloseness:Closeness;
  finalSuggestedRating:1|2|3|4;
  reason:string|null;
};
export type FlashcardDraft={
  id:string;card:NativeCardContent;cardFingerprint:string;expectedVersion:number;
  response:string;hintCount:number;assistance:string[];startedAt:string;
  revealedAt:string|null;pending:PendingFlashcardWrite|null;heldReason:string|null;
  firstKeystrokeAt?:string|null;activeVisibleMs?:number;tabHiddenCount?:number;lastVisibleAt?:string|null;
  check?:FlashcardCheck;appeal?:FlashcardDraftAppeal;
};
export type FlashcardRecovery={draft:FlashcardDraft;archivedAt:string;reason:string};
export type FlashcardDraftFile={schemaVersion:1;active:FlashcardDraft|null;recovery:FlashcardRecovery[]};
type StoragePort=Pick<Storage,'getItem'|'setItem'>;

const checkKeys=new Set(['closeness','source','explanation','suggestedRating','model']);
const appealKeys=new Set(['originalCloseness','originalExplanation','originalSuggestedRating','turns','decision','finalCloseness','finalSuggestedRating','reason']);
const gradeSources=new Set(['ai','exact','blank','dont_know','manual_ai_off','manual_timeout','manual_error','manual_recovered']);
const closenesses=new Set(['correct','close','incorrect']);
const decisions=new Set(['uphold','change']);
const telemetryKeys=new Set(['firstKeystrokeAt','activeVisibleMs','tabHiddenCount','gradeSource','aiModel','aiCloseness','aiExplanation','suggestedRating','ratingOverridden','appealed','appealOutcome','appealReason','appealFinalCloseness','appealFinalRating','appealTurns']);

function record(value:unknown):value is Record<string,unknown>{return typeof value==='object'&&value!==null&&!Array.isArray(value);}
function strings(value:unknown):value is string[]{return Array.isArray(value)&&value.every(item=>typeof item==='string');}
function instant(value:unknown):value is string{return typeof value==='string'&&Number.isFinite(new Date(value).getTime());}
function closeness(value:unknown):value is Closeness{return typeof value==='string'&&closenesses.has(value);}
function rating(value:unknown):value is 1|2|3|4{return typeof value==='number'&&[1,2,3,4].includes(value);}
function validAppealTurn(value:unknown):value is FlashcardAppealTurn {
  if(!record(value)||Object.keys(value).length!==2||typeof value.role!=='string'||!['user','assistant'].includes(value.role)||typeof value.content!=='string')return false;
  // Appeal turns are chat text: newlines are welcome, other control characters are not.
  return value.content.trim().length>0&&value.content.length<=800&&!/\p{Cc}/u.test(value.content.replace(/\n/gu,''));
}
function validAppeal(value:unknown):value is FlashcardDraftAppeal {
  if(!record(value)||Object.keys(value).length!==8||!Object.keys(value).every(k=>appealKeys.has(k)))return false;
  if(!closeness(value.originalCloseness)||!closeness(value.finalCloseness)||!rating(value.originalSuggestedRating)||!rating(value.finalSuggestedRating))return false;
  if(value.originalExplanation!==null&&(typeof value.originalExplanation!=='string'||value.originalExplanation.trim().length===0||value.originalExplanation.length>300||/\p{Cc}/u.test(value.originalExplanation)))return false;
  // The AI's one-line ruling reason stays single-line and bounded.
  if(value.reason!==null&&(typeof value.reason!=='string'||value.reason.trim().length===0||value.reason.length>200||/\p{Cc}/u.test(value.reason)))return false;
  if(value.decision!==null&&(typeof value.decision!=='string'||!decisions.has(value.decision)))return false;
  return Array.isArray(value.turns)&&value.turns.length<=12&&value.turns.every(validAppealTurn);
}
function validCheck(value:unknown):value is FlashcardCheck {
  if(!record(value))return false;
  if('fallback' in value)return Object.keys(value).length===2&&value.fallback===true&&typeof value.reason==='string'&&value.reason.trim().length>0;
  if(!Object.keys(value).every(k=>checkKeys.has(k)))return false;
  if(!('closeness' in value)||!('source' in value)||!('explanation' in value)||!('suggestedRating' in value))return false;
  if('model' in value&&value.model!==null&&(typeof value.model!=='string'||value.model.length>100||/\p{Cc}/u.test(value.model)))return false;
  return typeof value.closeness==='string'&&['correct','close','incorrect','empty'].includes(value.closeness)&&typeof value.source==='string'&&['exact','ai','empty','dont_know','manual'].includes(value.source)&&(value.explanation===null||(typeof value.explanation==='string'&&value.explanation.trim().length>0&&value.explanation.length<=300&&!/\p{Cc}/u.test(value.explanation)))&&typeof value.suggestedRating==='number'&&[1,2,3,4].includes(value.suggestedRating);
}
function validTelemetry(value:unknown):boolean {
  if(!record(value)||!Object.keys(value).every(k=>telemetryKeys.has(k)))return false;
  if('firstKeystrokeAt' in value&&value.firstKeystrokeAt!==null&&!instant(value.firstKeystrokeAt))return false;
  if('activeVisibleMs' in value&&(typeof value.activeVisibleMs!=='number'||!Number.isInteger(value.activeVisibleMs)||value.activeVisibleMs<0||value.activeVisibleMs>86_400_000))return false;
  if('tabHiddenCount' in value&&(typeof value.tabHiddenCount!=='number'||!Number.isInteger(value.tabHiddenCount)||value.tabHiddenCount<0||value.tabHiddenCount>10_000))return false;
  if('gradeSource' in value&&(typeof value.gradeSource!=='string'||!gradeSources.has(value.gradeSource)))return false;
  if('aiModel' in value&&value.aiModel!==null&&(typeof value.aiModel!=='string'||value.aiModel.length>100))return false;
  if('aiCloseness' in value&&value.aiCloseness!==null&&(typeof value.aiCloseness!=='string'||!['correct','close','incorrect'].includes(value.aiCloseness)))return false;
  if('aiExplanation' in value&&value.aiExplanation!==null&&(typeof value.aiExplanation!=='string'||value.aiExplanation.length>300))return false;
  if('suggestedRating' in value&&value.suggestedRating!==null&&(typeof value.suggestedRating!=='number'||![1,2,3,4].includes(value.suggestedRating)))return false;
  if('ratingOverridden' in value&&typeof value.ratingOverridden!=='boolean')return false;
  if('appealed' in value&&typeof value.appealed!=='boolean')return false;
  if('appealOutcome' in value&&value.appealOutcome!==null&&(typeof value.appealOutcome!=='string'||!['upheld','changed'].includes(value.appealOutcome)))return false;
  if('appealReason' in value&&value.appealReason!==null&&(typeof value.appealReason!=='string'||value.appealReason.length>200))return false;
  if('appealFinalCloseness' in value&&value.appealFinalCloseness!==null&&!closeness(value.appealFinalCloseness))return false;
  if('appealFinalRating' in value&&value.appealFinalRating!==null&&!rating(value.appealFinalRating))return false;
  if('appealTurns' in value&&(typeof value.appealTurns!=='number'||!Number.isInteger(value.appealTurns)||value.appealTurns<0||value.appealTurns>20))return false;
  return true;
}
function validDraft(value:unknown):value is FlashcardDraft {
  if(!record(value)||typeof value.id!=='string'||!record(value.card)||typeof value.card.id!=='string'||typeof value.card.front!=='string'||typeof value.card.back!=='string'||typeof value.card.source!=='string'||!strings(value.card.tags))return false;
  if(typeof value.cardFingerprint!=='string'||!/^[a-f0-9]{64}$/.test(value.cardFingerprint)||!Number.isInteger(value.expectedVersion)||Number(value.expectedVersion)<1||typeof value.response!=='string'||!Number.isInteger(value.hintCount)||Number(value.hintCount)<0||!strings(value.assistance)||!instant(value.startedAt)||(value.revealedAt!==null&&!instant(value.revealedAt))||(value.heldReason!==null&&typeof value.heldReason!=='string'))return false;
  if('firstKeystrokeAt' in value&&value.firstKeystrokeAt!==null&&!instant(value.firstKeystrokeAt))return false;
  if('activeVisibleMs' in value&&(typeof value.activeVisibleMs!=='number'||!Number.isInteger(value.activeVisibleMs)||value.activeVisibleMs<0||value.activeVisibleMs>86_400_000))return false;
  if('tabHiddenCount' in value&&(typeof value.tabHiddenCount!=='number'||!Number.isInteger(value.tabHiddenCount)||value.tabHiddenCount<0||value.tabHiddenCount>10_000))return false;
  if('lastVisibleAt' in value&&value.lastVisibleAt!==null&&!instant(value.lastVisibleAt))return false;
  if('check' in value&&(!validCheck(value.check)||value.revealedAt===null))return false;
  if('appeal' in value&&(!validAppeal(value.appeal)||value.revealedAt===null))return false;
  if(value.pending!==null){
    if(!record(value.pending)||!['review','control'].includes(String(value.pending.kind))||!record(value.pending.request))return false;
    const pending=value.pending.request;
    if(typeof pending.clientEventId!=='string'||pending.cardId!==value.card.id||pending.cardFingerprint!==value.cardFingerprint||pending.expectedVersion!==value.expectedVersion||!instant(pending.clientNow))return false;
    if(value.pending.kind==='review'&&(pending.response!==value.response||pending.hintCount!==value.hintCount||!strings(pending.assistance)||JSON.stringify(pending.assistance)!==JSON.stringify(value.assistance)||pending.startedAt!==value.startedAt||pending.revealedAt!==value.revealedAt||pending.revealed!==true||typeof pending.rating!=='number'||![1,2,3,4].includes(pending.rating)||('telemetry' in pending&&!validTelemetry(pending.telemetry))))return false;
    if(value.pending.kind==='control'&&!['keep','reset','suspend','resume'].includes(String(pending.action)))return false;
  }
  return true;
}

export function decodeFlashcardDraftFile(raw:string|null):FlashcardDraftFile {
  if(raw===null)return {schemaVersion:1,active:null,recovery:[]};
  const value:unknown=JSON.parse(raw);
  if(!record(value)||value.schemaVersion!==1||(value.active!==null&&!validDraft(value.active))||!Array.isArray(value.recovery)||!value.recovery.every(item=>record(item)&&validDraft(item.draft)&&instant(item.archivedAt)&&typeof item.reason==='string'))throw new Error('The saved flashcard draft could not be read. It has not been overwritten. Save a recovery copy before clearing browser data.');
  return value as FlashcardDraftFile;
}

/** Browser storage holds unfinished work only; SQLite receipts remain authoritative.
 * Compare the previous bytes before replacing anything so another tab cannot silently
 * replace this tab's pending request. A rejected write must never reach the server. */
export class FlashcardDraftStorage {
  private previous:string|null;
  private readonly storage:StoragePort;
  constructor(storage:StoragePort){this.storage=storage;this.previous=storage.getItem(FLASHCARD_DRAFT_KEY);}
  read():FlashcardDraftFile{return decodeFlashcardDraftFile(this.previous);}
  write(value:FlashcardDraftFile):void {
    if(this.storage.getItem(FLASHCARD_DRAFT_KEY)!==this.previous)throw new Error('Flashcard work changed in another tab. Reload to recover that work before continuing. Your current text remains in this tab.');
    const serialized=JSON.stringify(value);
    // Validate our own envelope before a durable write as well as on recovery.
    decodeFlashcardDraftFile(serialized);
    this.storage.setItem(FLASHCARD_DRAFT_KEY,serialized);
    this.previous=serialized;
  }
}

export function freshFlashcardDraft(item:NativeQueueItem,id:string,now:string,visible=true):FlashcardDraft {
  return {
    id,card:item.card,cardFingerprint:item.cardFingerprint,expectedVersion:item.version,
    response:'',hintCount:0,assistance:[],startedAt:now,revealedAt:null,pending:null,heldReason:null,
    firstKeystrokeAt:null,activeVisibleMs:0,tabHiddenCount:0,lastVisibleAt:visible?now:null,
  };
}
export function draftMatchesCard(draft:FlashcardDraft,item:NativeQueueItem|undefined):boolean {
  return !!item&&item.card.id===draft.card.id&&item.card.front===draft.card.front&&item.card.back===draft.card.back&&item.card.source===draft.card.source&&JSON.stringify(item.card.tags)===JSON.stringify(draft.card.tags)&&!item.missing&&!item.stale&&!item.suspended&&item.cardFingerprint===draft.cardFingerprint&&item.version===draft.expectedVersion;
}
export function archiveFlashcardDraft(file:FlashcardDraftFile,reason:string,now:string):FlashcardDraftFile {
  if(!file.active)return file;
  return {...file,active:null,recovery:[...file.recovery,{draft:file.active,reason,archivedAt:now}]};
}
