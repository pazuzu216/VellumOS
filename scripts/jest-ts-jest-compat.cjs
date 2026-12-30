const crypto = require('crypto');
const ts = require('typescript');

module.exports = {
  process(sourceText, sourcePath) {
    const output = ts.transpileModule(sourceText, {
      fileName: sourcePath,
      compilerOptions: {
        esModuleInterop: true,
        module: ts.ModuleKind.CommonJS,
        moduleResolution: ts.ModuleResolutionKind.NodeJs,
        target: ts.ScriptTarget.ES2019,
      },
    }).outputText;
    return { code: output };
  },
  getCacheKey(sourceText, sourcePath, options) {
    const jestConfigString = typeof options === 'string' ? options : options?.configString;
    return crypto
      .createHash('sha1')
      .update(sourceText)
      .update(sourcePath)
      .update(String(jestConfigString || ''))
      .digest('hex');
  },
};
