import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canTurn, empty, locate, normalize, percent, validState, validateBody } from '../web/model.js';
const page = {id:'a'.repeat(24)+'-1',position:0,offset:0,text:'本文。',parts:[{text:'本文。'}]};
test('検索で全角、半角、かなを正規化する',()=>assert.equal(normalize(' ﾅﾂﾒ Ａ '),'なつめa'));
test('長文の境界でのみページ送りできる',()=>{
  assert.equal(canTurn(100,200,1),false);
  assert.equal(canTurn(199,200,1),false);
  assert.equal(canTurn(200,200,1),true);
  assert.equal(canTurn(100,200,-1),false);
  assert.equal(canTurn(0,200,-1),true);
});
test('更新後の位置は本文を照合し、一意に復元する',()=>{
  const other={...page,text:'別の文。',id:'b'.repeat(24)+'-1'};
  assert.equal(locate([other,{...page,offset:10}],page),1);
  assert.equal(locate([other,{...page,offset:10},{...page,offset:20}],page),-1);
  assert.equal(locate([other],page),-1);
});
test('進捗は読了まで100%にならない',()=>{
  assert.equal(percent({position:0,total:1,finished:false}),99);
  assert.equal(percent({finished:true}),100);
});
test('壊れたバックアップと本文を拒否する',()=>{
  assert.equal(validState(empty()),true);
  assert.equal(validState({...empty(),quotes:{bad:{}}}),false);
  assert.equal(validState({...empty(),settings:{vertical:true}}),false);
  const meta={id:'123',count:1};
  assert.equal(validateBody({id:'123',pages:[page]},meta),true);
  assert.equal(validateBody({id:'123',pages:[{...page,parts:[{text:'欠落'}]}]},meta),false);
});
test('作品ごとの感想を復元でき、古いバックアップにも対応する',()=>{
  const {impressions,...oldBackup}=empty();
  assert.equal(validState(oldBackup),true);
  assert.equal(validState({...oldBackup,impressions:{'001':'読書中の感想\n続きが楽しみ'}}),true);
  assert.equal(validState({...oldBackup,impressions:{'001':42}}),false);
  assert.equal(validState({...oldBackup,impressions:{unknown:'感想'}}),false);
});
test('本棚から削除した作品の情報を検証し、古いバックアップにも対応する',()=>{
  const {removedFromShelf,...oldBackup}=empty();
  assert.equal(validState(oldBackup),true);
  assert.equal(validState({...oldBackup,removedFromShelf:['000001']}),true);
  assert.equal(validState({...oldBackup,removedFromShelf:['invalid']}),false);
  assert.equal(validState({...oldBackup,removedFromShelf:{'000001':true}}),false);
});
test('読書メモと感想は個別に保存でき、読書メモのないバックアップも読み込める',()=>{
  const {readingNotes,...oldBackup}=empty();
  assert.equal(validState(oldBackup),true);
  assert.equal(validState({...oldBackup,impressions:{'001':'感想'},readingNotes:{'001':'前半\n後半'}}),true);
  assert.equal(validState({...oldBackup,readingNotes:{'001':[]}}),false);
  assert.equal(validState({...oldBackup,readingNotes:{invalid:'メモ'}}),false);
});
