import {describe,expect,it} from 'vitest';
import {archiveFlashcardDraft,decodeFlashcardDraftFile,draftMatchesCard,FLASHCARD_DRAFT_KEY,FlashcardDraftStorage,freshFlashcardDraft,type FlashcardDraftFile} from '../apps/web/src/native-flashcard-draft';
import {flashcardTime} from '../apps/web/src/flashcard-time';
import type {NativeQueueItem,NativeReviewTelemetry} from '../packages/shared/src/native-fsrs';

const t0='2026-11-09T00:00:00.000Z';
const item:NativeQueueItem={card:{id:'synthetic.card',front:'Synthetic question',back:'Synthetic answer',source:'Synthetic source',tags:[]},cardFingerprint:'a'.repeat(64),acknowledgedFingerprint:'a'.repeat(64),version:1,suspended:false,stale:false,missing:false,schedule:{due:t0,stability:0,difficulty:0,elapsed_days:0,scheduled_days:0,learning_steps:0,reps:0,lapses:0,state:0}};
function memoryStorage(){const values=new Map<string,string>();return {getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);}};}
function pendingFile():FlashcardDraftFile {
  const draft=freshFlashcardDraft(item,'synthetic-draft',t0);
  draft.response='  café 漢字\n\tKeep exact whitespace.  ';
  draft.hintCount=1;draft.assistance=['study_hint','pasted_text'];draft.revealedAt=t0;
  draft.pending={kind:'review',request:{clientEventId:'3d1318b0-ab5d-4928-8e92-3f3a467169a5',cardId:item.card.id,cardFingerprint:item.cardFingerprint,expectedVersion:1,response:draft.response,hintCount:1,assistance:[...draft.assistance],rating:3,revealed:true,revealedAt:t0,startedAt:t0,clientNow:t0}};
  return {schemaVersion:1,active:draft,recovery:[]};
}
const appealReason='The response names the same statutory rule.';
function appealDraft(){
  return {
    originalCloseness:'close' as const,originalExplanation:'Name the missing concept.',originalSuggestedRating:2 as const,
    turns:[
      {role:'user' as const,content:"Why wasn't this marked correct?\nMy wording captures the rule."},
      {role:'assistant' as const,content:'The rule is present; updating the grade.'},
    ],
    decision:'change' as const,finalCloseness:'correct' as const,finalSuggestedRating:3 as const,reason:appealReason,
  };
}
function appealFile():FlashcardDraftFile {
  const file=pendingFile();
  file.active!.check={closeness:'close',source:'ai',explanation:'Name the missing concept.',suggestedRating:2,model:'deepseek-flash'};
  file.active!.appeal=appealDraft();
  if(file.active!.pending?.kind==='review'){
    file.active!.pending.request.telemetry={
      gradeSource:'ai',aiModel:'deepseek-flash',aiCloseness:'close',aiExplanation:'Name the missing concept.',
      suggestedRating:2,ratingOverridden:true,appealed:true,appealOutcome:'changed',
      appealReason,appealFinalCloseness:'correct',appealFinalRating:3,appealTurns:1,
    };
  }
  return file;
}

describe('native flashcard unfinished work',()=>{
  it('round-trips exact response, assistance, original content and frozen submission through reload',()=>{
    const storage=memoryStorage(),file=pendingFile();
    new FlashcardDraftStorage(storage).write(file);
    const reloaded=new FlashcardDraftStorage(storage).read();
    expect(reloaded).toEqual(file);
    expect(JSON.stringify(reloaded.active?.pending)).toBe(JSON.stringify(file.active?.pending));
    expect(reloaded.active?.response).toBe('  café 漢字\n\tKeep exact whitespace.  ');
  });
  it('cannot silently replace newer work from another tab or a later mounted editor',()=>{
    const storage=memoryStorage(),oldEditor=new FlashcardDraftStorage(storage),newEditor=new FlashcardDraftStorage(storage);
    newEditor.write(pendingFile());
    expect(()=>oldEditor.write({schemaVersion:1,active:null,recovery:[]})).toThrow('another tab');
    expect(new FlashcardDraftStorage(storage).read()).toEqual(pendingFile());
  });
  it('preserves pending payload non-lossily when explicitly closing held work',()=>{
    const file=pendingFile();file.active!.heldReason='Synthetic conflict';
    const archived=archiveFlashcardDraft(file,'Explicit recovery','2026-11-10T00:00:00.000Z');
    expect(archived.active).toBeNull();
    expect(archived.recovery[0]?.draft).toEqual(file.active);
    expect(decodeFlashcardDraftFile(JSON.stringify(archived))).toEqual(archived);
    expect(file.active?.pending).not.toBeNull();
  });
  it('holds a changed fingerprint, stale version, suspension, missing card or different card',()=>{
    const draft=freshFlashcardDraft(item,'synthetic-draft',t0);
    expect(draftMatchesCard(draft,item)).toBe(true);
    for(const changed of [undefined,{...item,card:{...item.card,id:'another.card'}},{...item,card:{...item.card,back:'Changed answer'}},{...item,cardFingerprint:'b'.repeat(64)},{...item,version:2},{...item,stale:true},{...item,suspended:true},{...item,missing:true}])expect(draftMatchesCard(draft,changed)).toBe(false);
  });
  it('refuses corrupt or cross-card pending data without deleting the original bytes',()=>{
    const storage=memoryStorage(),file=pendingFile();
    file.active!.pending!.request.cardId='another.card';
    const raw=JSON.stringify(file);storage.setItem(FLASHCARD_DRAFT_KEY,raw);
    expect(()=>new FlashcardDraftStorage(storage).read()).toThrow('not been overwritten');
    expect(storage.getItem(FLASHCARD_DRAFT_KEY)).toBe(raw);
  });
  it('reports quota failures before a caller can send a pending request',()=>{
    const storage={getItem:()=>null,setItem:()=>{throw new Error('Synthetic quota error');}};
    expect(()=>new FlashcardDraftStorage(storage).write(pendingFile())).toThrow('Synthetic quota error');
  });
  it('keeps schema version 1 and accepts old revealed drafts without a check',()=>{
    const file=pendingFile();file.active!.pending=null;
    const recovered=decodeFlashcardDraftFile(JSON.stringify(file));
    expect(recovered).toEqual(file);
    expect(recovered.active?.check).toBeUndefined();
    expect(FLASHCARD_DRAFT_KEY).toBe('sei.native-flashcards.draft.v1');
  });
  it('round-trips completed checks and fallbacks without altering frozen review bytes',()=>{
    const checks=[
      {closeness:'correct',source:'exact',explanation:'Matches the target answer.',suggestedRating:4},
      {closeness:'close',source:'ai',explanation:'Name the missing concept.',suggestedRating:2},
      {closeness:'incorrect',source:'ai',explanation:'Revisit the target.',suggestedRating:1},
      {closeness:'empty',source:'empty',explanation:null,suggestedRating:1},
      {closeness:'empty',source:'dont_know',explanation:null,suggestedRating:1},
      {closeness:'correct',source:'manual',explanation:null,suggestedRating:3},
      {fallback:true,reason:'AI checking is off; choose a rating.'},
    ];
    for(const check of checks){
      const file=pendingFile(),rawPending=JSON.stringify(file.active!.pending);
      const raw=JSON.stringify({...file,active:{...file.active,check}});
      const recovered=decodeFlashcardDraftFile(raw);
      expect(recovered.active?.check).toEqual(check);
      expect(JSON.stringify(recovered.active?.pending)).toBe(rawPending);
    }
  });
  it('rejects malformed check results instead of silently accepting or replacing saved work',()=>{
    const correct={closeness:'correct',source:'ai',explanation:'The concept matches.',suggestedRating:3};
    const invalid=[null,{},[],{...correct,closeness:'mastered'},{...correct,source:'provider'},
      {...correct,closeness:['correct']},{...correct,source:['ai']},
      {...correct,suggestedRating:0},{...correct,suggestedRating:2.5},{...correct,suggestedRating:5},
      {...correct,explanation:''},{...correct,explanation:' '},{...correct,explanation:'a'.repeat(301)},
      {...correct,explanation:'Line\nbreak'},{...correct,explanation:'Null\u0000character'},
      {...correct,score:100},{...correct,fallback:true},{fallback:false,reason:'Unavailable'},
      {fallback:true,reason:''},{fallback:true,reason:' '},{fallback:true,reason:'Unavailable',rating:1},
    ];
    for(const check of invalid){
      const file=pendingFile(),storage=memoryStorage();
      const raw=JSON.stringify({...file,active:{...file.active,check}});
      storage.setItem(FLASHCARD_DRAFT_KEY,raw);
      expect(()=>new FlashcardDraftStorage(storage).read()).toThrow('not been overwritten');
      expect(storage.getItem(FLASHCARD_DRAFT_KEY)).toBe(raw);
    }
    const file=pendingFile();
    expect(()=>decodeFlashcardDraftFile(JSON.stringify({...file,active:{...file.active,pending:null,revealedAt:null,check:correct}}))).toThrow('not been overwritten');
  });
  it('recovers legacy v1 drafts without visibility/telemetry fields and validates check model and telemetry',()=>{
    const legacy={
      schemaVersion:1,
      active:{
        id:'legacy-draft',card:item.card,cardFingerprint:item.cardFingerprint,expectedVersion:1,
        response:'Legacy recall',hintCount:0,assistance:[],startedAt:t0,revealedAt:null,pending:null,heldReason:null,
      },
      recovery:[],
    };
    const storage=memoryStorage();
    storage.setItem(FLASHCARD_DRAFT_KEY,JSON.stringify(legacy));
    expect(new FlashcardDraftStorage(storage).read()).toEqual(legacy);

    const file=pendingFile();
    file.active!.firstKeystrokeAt=t0;
    file.active!.activeVisibleMs=4500;
    file.active!.tabHiddenCount=2;
    file.active!.lastVisibleAt=null;
    file.active!.check={closeness:'close',source:'ai',explanation:'Tighten the named statute.',suggestedRating:2,model:'deepseek-flash'};
    if(file.active!.pending?.kind==='review'){
      file.active!.pending.request.telemetry={
        firstKeystrokeAt:t0,activeVisibleMs:4500,tabHiddenCount:2,gradeSource:'ai',
        aiModel:'deepseek-flash',aiCloseness:'close',aiExplanation:'Tighten the named statute.',
        suggestedRating:2,ratingOverridden:true,
      };
    }
    const roundTripped=decodeFlashcardDraftFile(JSON.stringify(file));
    expect(roundTripped).toEqual(file);
    expect(()=>decodeFlashcardDraftFile(JSON.stringify({...file,active:{...file.active,tabHiddenCount:-1}}))).toThrow('not been overwritten');
  });
  it('round-trips appeal chat, ruling and appeal telemetry without altering frozen review bytes',()=>{
    const storage=memoryStorage(),file=appealFile(),rawPending=JSON.stringify(file.active!.pending);
    new FlashcardDraftStorage(storage).write(file);
    const reloaded=new FlashcardDraftStorage(storage).read();
    expect(reloaded).toEqual(file);
    expect(reloaded.active?.appeal).toEqual(file.active?.appeal);
    expect(JSON.stringify(reloaded.active?.pending)).toBe(rawPending);
  });
  it('rejects malformed appeal state instead of silently accepting or replacing saved work',()=>{
    const base=appealDraft();
    const withoutReason=Object.fromEntries(Object.entries(base).filter(([key])=>key!=='reason'));
    const invalid:unknown[]=[
      null,{},
      {...base,originalCloseness:'empty'},{...base,finalCloseness:'mastered'},
      {...base,originalSuggestedRating:0},{...base,originalSuggestedRating:2.5},{...base,finalSuggestedRating:5},
      {...base,decision:'accepted'},{...base,reason:''},{...base,reason:' '},{...base,reason:'a'.repeat(201)},
      {...base,reason:'Line\nbreak'},{...base,reason:'Null\u0000'},
      {...base,originalExplanation:''},{...base,originalExplanation:'a'.repeat(301)},{...base,originalExplanation:'Line\nbreak'},
      {...base,turns:'nope'},{...base,turns:[{role:'system',content:'Synthetic'}]},
      {...base,turns:[{role:'user',content:''}]},{...base,turns:[{role:'user',content:' '}]},
      {...base,turns:[{role:'user',content:'a'.repeat(801)}]},{...base,turns:[{role:'user',content:'Null\u0000'}]},
      {...base,turns:[{role:'user',content:'Synthetic',extra:true}]},
      {...base,turns:Array.from({length:13},()=>({role:'user',content:'Synthetic'}))},
      {...base,extra:true},withoutReason,
    ];
    for(const appeal of invalid){
      const file=appealFile(),storage=memoryStorage();
      const raw=JSON.stringify({...file,active:{...file.active,appeal}});
      storage.setItem(FLASHCARD_DRAFT_KEY,raw);
      expect(()=>new FlashcardDraftStorage(storage).read()).toThrow('not been overwritten');
      expect(storage.getItem(FLASHCARD_DRAFT_KEY)).toBe(raw);
    }
  });
  it('rejects appeal state before reveal and malformed appeal telemetry',()=>{
    const file=appealFile();
    expect(()=>decodeFlashcardDraftFile(JSON.stringify({...file,active:{...file.active,revealedAt:null,pending:null,check:undefined}}))).toThrow('not been overwritten');
    const pending=file.active!.pending;
    if(pending?.kind!=='review')throw new Error('Expected a frozen review draft');
    const telemetry=pending.request.telemetry;
    const invalid:unknown[]=[
      {...telemetry,appealed:'yes'},{...telemetry,appealOutcome:'other'},
      {...telemetry,appealReason:'a'.repeat(201)},{...telemetry,appealReason:5},
      {...telemetry,appealFinalCloseness:'empty'},{...telemetry,appealFinalRating:5},
      {...telemetry,appealTurns:21},{...telemetry,appealTurns:-1},{...telemetry,appealTurns:1.5},
      {...telemetry,appeal:true},
    ];
    for(const next of invalid){
      const broken=appealFile(),brokenPending=broken.active!.pending;
      if(brokenPending?.kind!=='review')throw new Error('Expected a frozen review draft');
      brokenPending.request.telemetry=next as NativeReviewTelemetry;
      expect(()=>decodeFlashcardDraftFile(JSON.stringify(broken))).toThrow('not been overwritten');
    }
  });
});

describe('native flashcard schedule labels',()=>{
  it('uses America/New_York across spring and fall DST changes',()=>{
    expect(flashcardTime('2026-03-08T06:59:00.000Z')).toContain('1:59 AM EST');
    expect(flashcardTime('2026-03-08T07:00:00.000Z')).toContain('3:00 AM EDT');
    expect(flashcardTime('2026-11-01T05:59:00.000Z')).toContain('1:59 AM EDT');
    expect(flashcardTime('2026-11-01T06:00:00.000Z')).toContain('1:00 AM EST');
    expect(flashcardTime('not a date')).toBe('Invalid schedule');
  });
});
