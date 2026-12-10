import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installReader } from '../web/reader.js';

class Surface extends EventTarget {
  scrollTop = 0;
  scrollLeft = 0;
  scrollHeight = 400;
  clientHeight = 400;
  scrollWidth = 300;
  clientWidth = 300;
  setPointerCapture() {}
  send(type, x, y, extra = {}) {
    this.dispatchEvent(Object.assign(new Event(type,{cancelable:true}),{
      clientX:x,clientY:y,pointerId:1,isPrimary:true,button:0,...extra
    }));
  }
}
function reader(vertical = false) {
  Object.defineProperty(globalThis,'document',{value:new EventTarget(),configurable:true});
  const surface=new Surface();
  const turns=[];
  let toggles=0;
  const io=installReader({surface,active:()=>true,vertical:()=>vertical,turn:direction=>turns.push(direction),
    toggle:()=>toggles++,menuOpen:()=>false,update:()=>{},blocked:()=>false});
  function swipe(x,y) {
    surface.send('pointerdown',0,0);
    surface.send('pointermove',x,y);
    surface.send('pointerup',x,y);
  }
  return {surface,io,turns,swipe,toggles:()=>toggles};
}
test('勢いのあるスワイプでも１文ずつ進み、逆方向で戻る',()=>{
  const {surface,turns,swipe,toggles}=reader();
  surface.send('pointerdown',0,0);
  for(const y of [-50,-90,-150,-250]) surface.send('pointermove',0,y);
  assert.deepEqual(turns,[]);
  surface.send('pointerup',0,-250);
  swipe(0,180);
  swipe(3,2);
  assert.deepEqual(turns,[1,-1]);
  assert.equal(toggles(),1);
});
test('横書き長文では同じジェスチャーで末尾到達とページ送りをしない',()=>{
  const {surface,turns,swipe}=reader();
  surface.scrollHeight=600;
  swipe(0,-200);
  assert.equal(surface.scrollTop,200);
  assert.deepEqual(turns,[]);
  swipe(0,-80);
  assert.deepEqual(turns,[1]);
});
test('縦書き長文は横にスクロールし、先頭と末尾でのみ文を移る',()=>{
  const {surface,turns,swipe}=reader(true);
  surface.scrollWidth=500;
  swipe(0,-100);
  assert.deepEqual(turns,[]);
  swipe(200,0);
  assert.equal(surface.scrollLeft,-200);
  swipe(0,-100);
  assert.deepEqual(turns,[1]);
});
test('同じホイール入力の連続イベントで慣性移動しない',()=>{
  const {surface,turns}=reader();
  for(const delta of [15,30,200,150,100,75,50,40]) {
    surface.send('wheel',0,0,{deltaX:0,deltaY:delta,deltaMode:0,ctrlKey:false});
  }
  assert.deepEqual(turns,[1]);
});
