const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = name => fs.readFileSync(__dirname + "/../app/static/" + name, "utf8");
const palette = JSON.parse(source("app.js").match(/const NAVER_PALETTE = (\[[^;]+\])/)[1]);
const web = "b93b4f af5131 a7741c 167364 343fa6 6024b0 5e6068 e4617a e0744e daa12b 26aa85 506ee2 8d4de2 777d85 fe90a9 fa9a7a f5d064 69d4a5 7fa9fd ba8ef4 a8aeb2 fdd6de fedac9 f9eeac cdf4d4 cce2ff e3d1fa d9dbdb ffecf1 ffefe1 fcf8cf ebfae3 e8f4ff f8eaff efefef".split(" ");
const fields = web.map((hex, i) => ({
  getClientRects: () => [1], value: i === 11 ? " 파랑 " : i === 1 ? "주황" : "",
  parentElement: {querySelector: () => ({className: "_category_color cl_box calendar_color_" + hex})}
}));
const read = origin => vm.runInNewContext(source("read-naver-categories.js"), {
  location: {origin}, document: {querySelectorAll: () => fields}
});
assert.equal(read("https://nid.naver.com"), null);
const rows = read("https://calendar.naver.com");
fields.pop();
assert.equal(read("https://calendar.naver.com"), null);

function element() {
  return {style:{}, children:[], append(...items){this.children.push(...items)},
    querySelector(){return this.children[0]},replaceChildren(){this.children=[]}};
}
const ui = {}, $ = id => ui[id] ||= element();
const modal = $("#naver-preview");
modal.append(element());
modal.showModal = () => modal.open = true;
modal.close = () => {modal.open = false; modal.onclose()};
const original = {22:{name:"기존",color:"#123456"}, 1:{name:"보존"}};
let data = rows, saved;
const context = { $, el:element, NAVER_PALETTE:palette, catSettings:original,
  window:{pywebview:{api:{read_naver_categories:async()=>data}}},
  addEventListener(){}, toast(){}, render(){}, renderCategories(){},
  store:{set(k,v){assert.equal(k,"catSettings");saved=v}} };
vm.runInNewContext(source("naver-import.js"),context);
(async()=>{
  const click = $("#import-naver").onclick;
  for (const bad of [null, rows.slice(1), [...rows.slice(1),rows[1]],
                     [...rows.slice(1),{hex:"abcdef",name:"?"}]]) {
    data=bad; await click(); assert.ok(!modal.open); assert.equal(saved,undefined);
  }
  data=rows.reverse(); await click(); assert.ok(modal.open);
  $("#naver-cancel").onclick(); assert.equal(saved,undefined);
  await click();
  const boxes = $("#naver-changes").children.map(row=>row.children[0]);
  assert.deepEqual(boxes.map(b=>b.checked),[false,true,false]);
  boxes[2].checked=true; boxes[2].onchange();
  modal.querySelector().onsubmit({preventDefault(){}});
  assert.equal(saved[1].name,"보존"); assert.equal(saved[6].name,"주황");
  assert.equal(saved[22].name,"파랑"); assert.equal(saved[22].color,"#123456");
  assert.equal(original[22].name,"기존");
  console.log("Naver import: origin, 35 colors, aliases, invalid data, preview, cancel and selective apply passed");
})().catch(e=>{console.error(e);process.exitCode=1});
