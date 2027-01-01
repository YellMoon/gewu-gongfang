'use strict';
// Verify the modal shell and the registered fields in each resource editor.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const cp = require('node:child_process');
const file = path.join(__dirname,'DataPageLayout.tsx');
const source = fs.readFileSync(file,'utf8');
assert(!/\bDrawer\b/.test(source),'resource editor must be a modal, not a side drawer');
const compiled = ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.React,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText;
const symbols={Card:()=>null,Modal:()=>null};
const exportsObject={};
new Function('require','exports',compiled)(name=>name==='react'?React:symbols,exportsObject);
const content=React.createElement('input',{defaultValue:'原字段'});
const footer=React.createElement('button',{},'确定');
const onCancel=()=>{};
const result=exportsObject.default({toolbar:'工具',table:'列表',modalOpen:true,modalTitle:'编辑学生',modalContent:content,modalWidth:560,modalFooter:footer,onModalCancel:onCancel,destroyOnClose:true,editorModal:true});
const modal=React.Children.toArray(result.props.children).find(child=>child.type===symbols.Modal);
assert(modal); assert.equal(modal.props.open,true); assert.equal(modal.props.title,'编辑学生');
assert.equal(modal.props.width,'min(560px, calc(100vw - 16px))');
assert.equal(modal.props.onCancel,onCancel); assert.equal(modal.props.children,content);
assert.equal(modal.props.footer,footer); assert.equal(modal.props.destroyOnHidden,true);
assert.equal(modal.props.centered, true);
assert.equal(modal.props.className, 'editor-modal editor-modal--form');
assert(!('onClose' in modal.props),'Modal must forward cancellation through onCancel');
const defaultLayout = exportsObject.default({ modalOpen: true, modalContent: content });
const defaultModal = React.Children.toArray(defaultLayout.props.children).find(child => child.type === symbols.Modal);
assert.equal(defaultModal.props.width, 'min(520px, calc(100vw - 16px))');
assert.equal(defaultModal.props.centered, false);
assert.equal(defaultModal.props.className, undefined);

const formFields = text => {
  const ast = ts.createSourceFile('page.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const fields = [];
  function visit(node) {
    if (ts.isJsxOpeningElement(node) && node.tagName.getText(ast) === 'Form.Item') {
      const name = node.attributes.properties.find(property =>
        ts.isJsxAttribute(property) && property.name.getText(ast) === 'name');
      if (name?.initializer && ts.isStringLiteral(name.initializer)) fields.push(name.initializer.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return fields.sort();
};

const editors = [['StudentList', 560], ['TeacherList', 520], ['RoomManager', 420], ['InstitutionManager', 520], ['SchoolManager', 460], ['PaymentList', 520]];
for (const [name, width] of editors) {
  const page=fs.readFileSync(path.join(__dirname,'../pages',name+'.tsx'),'utf8');
  assert(!/drawer(Open|Content|Title|Width|Footer)|onDrawerClose/.test(page),name+' retains a drawer API');
  assert(page.includes('modalOpen={modalVisible}'),name+' must preserve editor visibility state');
  assert(page.includes('onModalCancel={() => setModalVisible(false)}'),name+' must preserve cancellation');
  assert(page.includes('modalWidth={'+width+'}'),name+' editor width');
  const baseline = name === 'SchoolManager' ? 'c9c878ff' : '46f148bd';
  const prior=cp.execFileSync('git',['show',baseline+':src/pages/'+name+'.tsx'],{cwd:path.join(__dirname,'../..'),encoding:'utf8'});
  assert.match(page, /^\s+editorModal\s*$/m, name + ' opts into the shared editor modal');
  assert.deepEqual(formFields(page), formFields(prior), name + ' preserves the original form fields');
}
console.log('resource modal shell, editor widths and preserved form fields passed');
