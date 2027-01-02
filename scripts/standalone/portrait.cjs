const assert=require('node:assert/strict');

module.exports=async function portrait(browser,url){
  const page=await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true,deviceScaleFactor:2});
  try{
    page.setDefaultTimeout(process.env.PAGES_TEST_URL?90000:16000);
    await page.goto(url);
    await page.waitForFunction(()=>document.querySelector('#notepadTextarea_1')?.value.includes('NORTHWATCH'));
    const open=async()=>{
      await page.locator('#vellumMobileStart').tap();
      await page.locator('.vellum-mobile-start-tile').filter({hasText:'Maps'}).tap();
    };
    const map=page.frameLocator('#northwatch');
    const tap=name=>map.getByRole('button',{name,exact:true}).tap();
    const state=()=>page.evaluate(()=>JSON.parse(appStorage.getItem('northwatch-v1')));
    await open();
    await tap('Fit');
    const initial=(await state()).view.zoom;
    await tap('+');
    assert.ok((await state()).view.zoom>initial);
    await tap('Fit');
    const box=await map.locator('#boardCanvas').boundingBox();
    const x=n=>box.x+box.width/2+(n-400)*initial;
    const y=box.y+box.height/2+100*initial;
    await tap('Multi');
    for(const n of [300,380])await page.touchscreen.tap(x(n),y);
    assert.equal(await map.locator('output').textContent(),'2 selected');
    await tap('Move');
    const client=await page.context().newCDPSession(page);
    const touch=(type,n)=>client.send('Input.dispatchTouchEvent',{type,touchPoints:n?[{x:x(n),y}]:[]});
    await touch('touchStart',300);
    await touch('touchMove',390);
    await page.waitForTimeout(150);
    await touch('touchEnd');
    await client.detach();
    await page.waitForFunction(()=>JSON.parse(appStorage.getItem('northwatch-v1')).positions[0].x>360);
    const moved=(await state()).positions;
    assert.ok(Math.abs(moved[1].x-moved[0].x-80)<1);
    await tap('Close');
    await page.locator('#northwatch').waitFor({state:'detached',timeout:3000});
    await open();
    await map.locator('output').waitFor();
    assert.deepEqual((await state()).positions,moved);
    await tap('Close');
    console.log('PASS portrait touch');
  }finally{await page.context().close()}
};
