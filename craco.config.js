const path = require('path');
module.exports = {
  webpack: {
    configure: (webpackConfig) => {
      const scope = webpackConfig.resolve?.plugins?.find(plugin => plugin?.constructor?.name === 'ModuleScopePlugin');
      scope?.allowedFiles.add(path.resolve(__dirname, 'shared/questionImportMetadata.js'));
      scope?.allowedFiles.add(path.resolve(__dirname, 'shared/studyQuestionDisplay.js'));
      scope?.allowedFiles.add(path.resolve(__dirname, 'shared/studyVideoLookup.js'));
      scope?.allowedFiles.add(path.resolve(__dirname, 'shared/physicsKaTeX.js'));
      scope?.allowedFiles.add(path.resolve(__dirname, 'shared/physicsKaTeX.css'));
      scope?.allowedFiles.add(path.resolve(__dirname, 'shared/questionDeduplication.js'));
      scope?.allowedFiles.add(path.resolve(__dirname, 'shared/questionDifficulty.js'));
      scope?.allowedFiles.add(path.resolve(__dirname, 'shared/personal-finance/ledger.js'));
      scope?.allowedFiles.add(path.resolve(__dirname, 'shared/personal-finance/assetRegister.js'));
      scope?.allowedFiles.add(path.resolve(__dirname, 'shared/personal-finance/tuitionReview.js'));
      scope?.allowedFiles.add(path.resolve(__dirname, 'shared/personal-finance/accountAnalytics.js'));
      scope?.allowedFiles.add(path.resolve(__dirname, 'shared/personal-finance/bankClassification.js'));
      scope?.allowedFiles.add(path.resolve(__dirname, 'shared/personal-finance/issueLabels.js'));
      scope?.allowedFiles.add(path.resolve(__dirname, 'shared/personal-finance/transactionStatisticsState.js'));
      scope?.allowedFiles.add(path.resolve(__dirname, 'shared/personal-finance/billPresentation.js'));
      scope?.allowedFiles.add(path.resolve(__dirname, 'shared/personal-finance/counterpartySettlements.js'));
      scope?.allowedFiles.add(path.resolve(__dirname, 'shared/courseColors.js'));
      scope?.allowedFiles.add(path.resolve(__dirname, 'shared/calendarHolidays.js'));
      // ModuleScopePlugin checks the original request before resolving .js.
      if (scope) {
        for (const file of [...scope.allowedFiles]) {
          if (file.endsWith('.js')) scope.allowedFiles.add(file.slice(0, -3));
        }
      }
      if (process.env.GEWU_E2E_SKIP_TYPECHECK === '1') {
        webpackConfig.plugins = webpackConfig.plugins.filter(plugin => (
          plugin?.constructor?.name !== 'ForkTsCheckerWebpackPlugin'
        ));
      }
      const oneOfRule = webpackConfig.module.rules.find(r => r.oneOf);
      if (oneOfRule) {
        const babelLoaderRule = oneOfRule.oneOf.find(
          r => r.loader && r.loader.includes('babel-loader')
        );
        if (babelLoaderRule) {
          const originalExclude = babelLoaderRule.exclude || [];
          babelLoaderRule.exclude = [
            ...(Array.isArray(originalExclude) ? originalExclude : [originalExclude]),
            /node_modules[\\/]docx[\\/]/,
          ];
          // src 里的 CommonJS 服务文件（module.exports）默认会被 babel 按
          // sourceType: 'module' 编译；一旦 babel 注入 @babel/runtime 的 ESM
          // helper import，webpack 就把它们当作 ES Module，运行时对
          // module.exports 赋值会抛出 "ES Modules may not assign module.exports"。
          // 与 CRA 对 node_modules 的处理一致，按文件内容自动判定模块类型。
          babelLoaderRule.options = {
            ...babelLoaderRule.options,
            overrides: [
              ...((babelLoaderRule.options && babelLoaderRule.options.overrides) || []),
              { test: /\.js$/, sourceType: 'unambiguous' },
            ],
          };
        }
      }
      return webpackConfig;
    },
  },
};
