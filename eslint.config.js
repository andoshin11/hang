import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  // migrations と contract.* は Prisma が生成する
  globalIgnores(['dist', 'coverage', 'migrations', 'src/prisma/contract.d.ts']),
  js.configs.recommended,
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: true } },
  },
  {
    // 評価用のページ。ビルドせずにブラウザで動かす
    files: ['src/evaluate-page/public/*.js'],
    languageOptions: {
      globals: Object.fromEntries(
        ['AbortSignal', 'clearTimeout', 'crypto', 'document', 'fetch', 'MutationObserver', 'performance', 'setTimeout', 'window'].map(
          (name) => [name, 'readonly'],
        ),
      ),
    },
  },
  {
    // supertest の body は any で返る
    files: ['test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
    },
  },
);
