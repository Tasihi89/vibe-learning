import test from 'node:test';
import assert from 'node:assert/strict';
import { versionVendorRefs } from '../serve.mjs';

test('页面里的 /_vendor/ 引用带内容指纹，换了内容指纹就变', () => {
  const out = versionVendorRefs('<link rel="stylesheet" href="/_vendor/vl-theme.css">\n<script src="/_vendor/vl-theme.js"></script>\n<script src="/_vendor/katex/katex.min.js"></script>');
  assert.match(out, /href="\/_vendor\/vl-theme\.css\?v=[0-9a-f]{10}"/);
  assert.match(out, /src="\/_vendor\/vl-theme\.js\?v=[0-9a-f]{10}"/);
  assert.match(out, /src="\/_vendor\/katex\/katex\.min\.js\?v=[0-9a-f]{10}"/);
});

test('不存在的文件、越界路径和已带参数的引用原样不动', () => {
  const src = '<script src="/_vendor/nope.js"></script><script src="/_vendor/../serve.mjs"></script><script src="/_vendor/vl-theme.js?v=x"></script>';
  assert.equal(versionVendorRefs(src), src);
});
