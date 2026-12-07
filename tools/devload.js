// 개발용: 샘플 사진 + 합성 TRITC(위치 어긋남 dx=9, dy=-6)를 앱에 넣는다.
// 브라우저 콘솔에서: await (await fetch('/tools/devload.js')).text().then(eval)
(async () => {
  const get = async (u, n, t) => new File([await (await fetch(u)).blob()], n, { type: t });
  const phase = await get('/samples/phase.jpg', '2.jpg', 'image/jpeg');
  const dapi = await get('/samples/dapi.jpg', '3.jpg', 'image/jpeg');
  const tritc = await get('/samples/synthetic_tritc.png', '4.png', 'image/png');
  await FNC.addFiles([phase, dapi, tritc]);
  return 'loaded';
})();
