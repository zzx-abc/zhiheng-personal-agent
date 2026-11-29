import {expect} from '@playwright/test';

// Uses the isolated authorized owner and saved OCR fixture created by functional-smoke.
// Every file and note is synthetic. The browser talks to the real intake and draft queue.
export async function verifyMaterialEntry(page,base){
 await page.goto(base);
 const capture=await page.evaluate(()=>{
  const canvas=document.createElement('canvas');
  canvas.width=560;canvas.height=180;
  const context=canvas.getContext('2d');
  context.fillStyle='white';context.fillRect(0,0,canvas.width,canvas.height);
  context.fillStyle='black';context.font='30px sans-serif';context.fillText('SYNTHETIC STRATEGY A',20,85);
  return canvas.toDataURL('image/png').split(',')[1];
 });
 async function paste(target,names){
  await target.evaluate((node,{capture,names})=>{
   const bytes=Uint8Array.from(atob(capture),c=>c.charCodeAt(0));
   const transfer=new DataTransfer();
   for(const name of names)transfer.items.add(new File([bytes],name,{type:'image/png'}));
   node.dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}));
  },{capture,names});
 }
 const home=page.getByLabel('说说你的想法',{exact:true});
 await home.fill('合成测试：想比较三份资料。');
 await paste(home,['SYNTHETIC-COMPOSER.png']);
 await page.getByRole('button',{name:'用这些截图起草策略'}).click();
 const strategy=page.getByRole('dialog',{name:'个人策略',exact:true});
 const composer=strategy.getByRole('form',{name:'策略截图与资料'});
 await expect(composer).toContainText('SYNTHETIC-COMPOSER.png');
 await expect(composer.getByLabel('策略资料说明')).toHaveValue('合成测试：想比较三份资料。');
 await strategy.getByRole('button',{name:'关闭窗口'}).click();
 await expect(home).toHaveValue('合成测试：想比较三份资料。');
 await page.getByRole('button',{name:'移除 SYNTHETIC-COMPOSER.png'}).click();await home.fill('');
 await page.getByRole('button',{name:'资料与想法',exact:true}).click();
 const row=page.locator('.library-list article').filter({hasText:'SYNTHETIC-OCR.png'});
 await row.getByRole('checkbox').check();
 await page.getByRole('button',{name:'用这些资料起草策略'}).click();
 await expect(composer).toContainText('SYNTHETIC-OCR.png');
 await paste(composer,['SYNTHETIC-PASTE-ONE.png','SYNTHETIC-PASTE-TWO.png']);
 await expect(composer.locator('.material-items li')).toHaveCount(3);
 const submit=composer.getByRole('button',{name:'用这些资料起草策略'});
 // Only fail the second upload. Retrying the action must reuse the first receipt.
 let uploads=0;
 const interrupt=route=>{
  if(route.request().method()==='POST'&&++uploads===2)return route.fulfill({status:503,json:{error:'合成中断：请重试。'}});
  return route.continue();
 };
 await page.route('**/api/library',interrupt);
 try{
  await submit.click();
  await expect(composer.getByRole('alert')).toContainText('合成中断');
  await expect(composer.locator('.material-items li')).toHaveCount(3);
  await submit.click();
  await expect(strategy.getByRole('article',{name:'资料策略草案'})).toContainText('来源材料');
  expect(uploads).toBe(3);
 }finally{await page.unroute('**/api/library',interrupt);}
 await page.reload();
 const draft=strategy.getByRole('article',{name:'资料策略草案'}).filter({hasText:'SYNTHETIC-OCR.png'}).first();
 await draft.getByRole('button').first().click();
 await expect(draft.locator('.material-original')).toHaveCount(3);
 await draft.locator('.material-original summary').filter({hasText:'SYNTHETIC-PASTE-ONE.png'}).click();
 await expect(draft.getByRole('img',{name:'SYNTHETIC-PASTE-ONE.png原图'})).toBeVisible();
 const body=await (await page.request.get(base+'/api/personal-strategy')).json();
 const sources=body.materialDrafts.find(d=>d.sources.some(s=>s.title==='SYNTHETIC-PASTE-TWO.png')).sources;
 expect(new Set(sources.map(s=>s.id)).size).toBe(3);
 await strategy.getByRole('button',{name:'关闭窗口'}).click();
 console.log('PASS personal-strategy screenshot intake: home and library handoff, two pastes, retry, saved three-source draft and original preview');
}
