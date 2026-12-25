import { describe, expect, it } from 'vitest';
import {
  AUTH_JSON_PROVIDER_MAP,
  detectPlatform,
  looksLikeApiKey,
  parseAuthJson,
  parseCsv,
  parseDotEnv,
  parseExportJson,
  parseJson,
  parseKeysFromFile,
  stripJsoncComments,
  stripTrailingCommas,
} from '../../lib/key-parser.js';

describe('key parser', () => {
  it('imports TokenHub credentials by environment name and provider alias', () => {
    expect(detectPlatform('TOKENHUB_')).toBe('tokenhub');
    expect(detectPlatform('TENCENTHUB_')).toBe('tokenhub');
    expect(AUTH_JSON_PROVIDER_MAP['tokenhub.tencentmaas.com']).toBe('tokenhub');
    expect(parseKeysFromFile('TOKENHUB_API_KEY=th_live_synthetic_not_a_real_key', '.env').keys).toEqual([
      expect.objectContaining({ platform: 'tokenhub', rawKey: 'TOKENHUB_API_KEY=th_live_synthetic_not_a_real_key' }),
    ]);
  });
  it('imports AntDigital keys by environment name or provider alias', () => {
    expect(detectPlatform('ANTDIGITAL_')).toBe('antdigital');
    expect(detectPlatform('DTMAAS_')).toBe('antdigital');
    expect(AUTH_JSON_PROVIDER_MAP['antdigital']).toBe('antdigital');
    expect(AUTH_JSON_PROVIDER_MAP['dtmaas']).toBe('antdigital');
    expect(parseKeysFromFile('ANTDIGITAL_API_KEY=ad_test_not_a_real_key_12345', '.env').keys).toEqual([
      expect.objectContaining({ platform: 'antdigital', rawKey: 'ANTDIGITAL_API_KEY=ad_test_not_a_real_key_12345' }),
    ]);
  });
  it('parses dotenv key/value files', () => {
    expect(parseDotEnv('ZHIPU_API_KEY="zp-test"\nQINIU_API_KEY=qn-test # comment')).toEqual([
      { key: 'ZHIPU_API_KEY', value: 'zp-test' },
      { key: 'QINIU_API_KEY', value: 'qn-test' },
    ]);
  });

  it('unquotes dotenv values that carry an inline comment', () => {
    expect(parseDotEnv('ZHIPU_API_KEY="zp-test" # primary\nQINIU_API_KEY=\'qn-test\'  # backup')).toEqual([
      { key: 'ZHIPU_API_KEY', value: 'zp-test' },
      { key: 'QINIU_API_KEY', value: 'qn-test' },
    ]);
  });

  it('drops a leading export from shell-style dotenv lines', () => {
    expect(parseDotEnv('export QINIU_API_KEY=qn-test\nexport\tZHIPU_API_KEY="zp-test" # primary')).toEqual([
      { key: 'QINIU_API_KEY', value: 'qn-test' },
      { key: 'ZHIPU_API_KEY', value: 'zp-test' },
    ]);
    const result = parseKeysFromFile('export QINIU_API_KEY=qiniu_test1234567890', '.env');
    expect(result.keys).toEqual([
      expect.objectContaining({ rawKey: 'QINIU_API_KEY=qiniu_test1234567890', platform: 'qiniu' }),
    ]);
  });

  it('keeps a # that is inside the quotes', () => {
    expect(parseDotEnv('ZHIPU_API_KEY="zp # test"')).toEqual([
      { key: 'ZHIPU_API_KEY', value: 'zp # test' },
    ]);
  });

  it('drops an opening quote whose closing quote was lost', () => {
    // Editor auto-quoting or a truncated paste yields `KEY="sk-abc` — the
    // credential must not import with the `"` glued to its front.
    expect(parseDotEnv('ZHIPU_API_KEY="zp-abc123')).toEqual([
      { key: 'ZHIPU_API_KEY', value: 'zp-abc123' },
    ]);
    expect(parseDotEnv("QINIU_API_KEY='qn-abc123")).toEqual([
      { key: 'QINIU_API_KEY', value: 'qn-abc123' },
    ]);
    // ...and the same line with a trailing inline comment.
    expect(parseDotEnv('ZHIPU_API_KEY="zp-abc123 # primary')).toEqual([
      { key: 'ZHIPU_API_KEY', value: 'zp-abc123' },
    ]);
    // The end-to-end import path: the value feeds the router as-is.
    const result = parseKeysFromFile('QINIU_API_KEY="qiniu_te...7890', '.env');
    expect(result.keys).toEqual([
      expect.objectContaining({ rawKey: 'QINIU_API_KEY=qiniu_te...7890', platform: 'qiniu' }),
    ]);
  });

  it('parses flat JSON string values', () => {
    expect(parseJson(JSON.stringify({ XFYUN_API_KEY: 'xf-test', PORT: 3001 }))).toEqual([
      { key: 'XFYUN_API_KEY', value: 'xf-test' },
    ]);
  });

  it('strips JSONC comments and trailing commas', () => {
    const jsonc = '{\n // comment\n "QINIU_API_KEY": "qn-test",\n}';
    expect(JSON.parse(stripTrailingCommas(stripJsoncComments(jsonc)))).toEqual({
      QINIU_API_KEY: 'qn-test',
    });
  });

  it('detects current provider prefixes', () => {
    expect(detectPlatform('ZHIPU_')).toBe('zhipu');
    expect(detectPlatform('MODELSCOPE_')).toBe('modelscope');
    expect(detectPlatform('MODEL_SCOPE_')).toBe('modelscope');
    expect(detectPlatform('SILICONFLOW_')).toBe('siliconflow');
    expect(detectPlatform('SILICONFLOW_CN_')).toBe('siliconflowcn');
    expect(detectPlatform('QIANFAN_')).toBe('qianfan');
    expect(detectPlatform('BAIDU_')).toBe('qianfan');
    expect(detectPlatform('ERNIE_')).toBe('qianfan');
    expect(detectPlatform('VOLCENGINE_')).toBe('volcengine');
    expect(detectPlatform('VOLC_')).toBe('volcengine');
    expect(detectPlatform('ARK_')).toBe('volcengine');
    expect(detectPlatform('DOUBAO_')).toBe('volcengine');
    expect(detectPlatform('LONGCAT_')).toBe('longcat');
    expect(detectPlatform('XFYUN_')).toBe('xfyun');
    expect(detectPlatform('SPARK_')).toBe('xfyun');
    expect(detectPlatform('IFLYTEK_')).toBe('xfyun');
    expect(detectPlatform('QINIU_')).toBe('qiniu');
    expect(detectPlatform('QNAIGC_')).toBe('qiniu');
    expect(detectPlatform('ANTDIGITAL_')).toBe('antdigital');
    expect(detectPlatform('DTMAAS_')).toBe('antdigital');
    expect(detectPlatform('TELEAI_')).toBe('teleai');
    expect(detectPlatform('TELECHAT_')).toBe('teleai');
    expect(detectPlatform('XINGCHEN_')).toBe('teleai');
    expect(detectPlatform('SCNET_')).toBe('scnet');
    expect(detectPlatform('XFMAAS_')).toBe('xfmaas');
    expect(detectPlatform('XINGCHEN_MAAS_')).toBe('xfmaas');
    expect(detectPlatform('TOKENHUB_')).toBe('tokenhub');
    expect(detectPlatform('TENCENT_MAAS_')).toBe('tokenhub');
    expect(detectPlatform('DASHSCOPE_')).toBe('bailian');
    expect(detectPlatform('BAILIAN_')).toBe('bailian');
    expect(detectPlatform('OLLAMA_')).toBe('ollama');
    expect(detectPlatform('OLLAMA_CLOUD_')).toBe('ollama');
    expect(detectPlatform('SAMBANOVA_')).toBeNull();
  });

  it('parses Hermes/OpenCode auth.json provider names', () => {
    expect(AUTH_JSON_PROVIDER_MAP['ollama-cloud']).toBe('ollama');
    expect(AUTH_JSON_PROVIDER_MAP['model-scope']).toBe('modelscope');
    expect(AUTH_JSON_PROVIDER_MAP['siliconflow-cn']).toBe('siliconflowcn');
    expect(AUTH_JSON_PROVIDER_MAP['api.siliconflow.cn']).toBe('siliconflowcn');
    expect(AUTH_JSON_PROVIDER_MAP['xingchen-maas']).toBe('xfmaas');
    expect(AUTH_JSON_PROVIDER_MAP['maas-api.cn-huabei-1.xf-yun.com']).toBe('xfmaas');
    expect(AUTH_JSON_PROVIDER_MAP['tencenthub']).toBe('tokenhub');
    expect(AUTH_JSON_PROVIDER_MAP['dashscope']).toBe('bailian');
    expect(AUTH_JSON_PROVIDER_MAP['maas.aliyuncs.com']).toBe('bailian');
    expect(AUTH_JSON_PROVIDER_MAP['supercomputing']).toBe('scnet');
    expect(AUTH_JSON_PROVIDER_MAP['api.scnet.cn']).toBe('scnet');
    expect(AUTH_JSON_PROVIDER_MAP['api-maas.teleai.com.cn']).toBe('teleai');
    const result = parseAuthJson(JSON.stringify({
      credential_pool: {
        zhipu: [{ id: '1', label: 'Zhipu', auth_type: 'api_key', access_token: 'zp-test' }],
        github: [{ id: '2', label: 'GitHub', auth_type: 'oauth', access_token: 'gho-test' }],
      },
    }));
    expect(result.keys).toEqual([
      { rawKey: 'Zhipu=zp-test', prefix: 'ZHIPU_', platform: 'zhipu' },
    ]);
    expect(result.skipped[0]).toContain('auth_type is oauth');
  });

  it('keeps unknown but key-like values for preview', () => {
    const result = parseKeysFromFile('ANTHROPIC_API_KEY=sk-ant-test-value\nPORT=3001', 'keys.env');
    expect(result.keys).toEqual([
      { rawKey: 'ANTHROPIC_API_KEY=sk-ant-test-value', prefix: 'ANTHROPIC_', platform: null },
    ]);
    expect(result.skipped).toEqual(['PORT: value does not look like an API key']);
  });

  it.each([
    ['ZHIPU', 'zhipu'], ['MODELSCOPE', 'modelscope'], ['QIANFAN', 'qianfan'], ['BAIDU', 'qianfan'],
    ['ERNIE', 'qianfan'], ['VOLCENGINE', 'volcengine'], ['ARK', 'volcengine'], ['DOUBAO', 'volcengine'],
    ['LONGCAT', 'longcat'], ['XFYUN', 'xfyun'], ['SPARK', 'xfyun'], ['QINIU', 'qiniu'],
    ['QNAIGC', 'qiniu'], ['ANTDIGITAL', 'antdigital'], ['TELEAI', 'teleai'], ['TELECHAT', 'teleai'],
    ['SCNET', 'scnet'], ['TOKENHUB', 'tokenhub'], ['TENCENTHUB', 'tokenhub'], ['DASHSCOPE', 'bailian'],
    ['OLLAMA_CLOUD', 'ollama'],
  ])('imports %s environment keys', (prefix, platform) => {
    const result = parseKeysFromFile(`${prefix}_API_KEY=not-a-real-provider-key`, 'keys.env');
    expect(result.keys).toHaveLength(1);
    expect(result.keys[0].platform).toBe(platform);
  });

  it('filters obvious non-key values', () => {
    expect(looksLikeApiKey('true')).toBe(false);
    expect(looksLikeApiKey('https://example.com')).toBe(false);
    expect(looksLikeApiKey('sk-valid-token')).toBe(true);
  });

  it('parses MyFreeAPI export JSON format', () => {
    const exportJson = JSON.stringify({
      version: 1,
      exportedAt: '2026-07-06T12:00:00Z',
      source: 'myfreeapi',
      keys: [
        { platform: 'zhipu', key: 'zp-test-key', label: 'Zhipu Key' },
        { platform: 'qiniu', key: 'qn-test-key', label: 'Qiniu Key' },
      ],
    });
    const result = parseExportJson(exportJson);
    expect(result).not.toBeNull();
    expect(result!.keys).toHaveLength(2);
    expect(result!.keys[0]).toEqual({ rawKey: 'Zhipu Key=zp-test-key', prefix: 'ZHIPU_', platform: 'zhipu', label: 'Zhipu Key' });
    expect(result!.keys[1]).toEqual({ rawKey: 'Qiniu Key=qn-test-key', prefix: 'QINIU_', platform: 'qiniu', label: 'Qiniu Key' });
    expect(result!.skipped).toHaveLength(0);
  });

  it('returns null for non-export JSON', () => {
    expect(parseExportJson('{"foo":"bar"}')).toBeNull();
    expect(parseExportJson('[1,2,3]')).toBeNull();
    expect(parseExportJson('not json')).toBeNull();
  });

  // The platform now rides along explicitly instead of being re-derived from
  // the generated prefix: 'custom' has no PREFIX_MAP entry, so inference alone
  // silently dropped every custom endpoint on import (#687).
  it('parses CSV format with header', () => {
    const csv = 'platform,key,label\n"zhipu","zp-test","Zhipu Key"\n"qiniu","qn-test","Qiniu Key"\n';
    expect(parseCsv(csv)).toEqual([
      { key: 'ZHIPU_KEY', value: 'zp-test', platform: 'zhipu', label: 'Zhipu Key' },
      { key: 'QINIU_KEY', value: 'qn-test', platform: 'qiniu', label: 'Qiniu Key' },
    ]);
  });

  it('parses newlines inside quoted CSV fields', () => {
    const csv = 'platform,key,label,base_url\n"qiniu","qn-test","work\nprimary",""\n';
    expect(parseCsv(csv)).toEqual([
      { key: 'QINIU_KEY', value: 'qn-test', platform: 'qiniu', label: 'work\nprimary' },
    ]);
  });

  it('parses multiline and normal CSV records with CRLF line endings', () => {
    const csv = 'platform,key,label,base_url\r\n' +
      '"qiniu","qn-test","work\r\nprimary",""\r\n' +
      '"zhipu","zp-test","Zhipu Key",""\r\n';
    expect(parseCsv(csv)).toEqual([
      { key: 'QINIU_KEY', value: 'qn-test', platform: 'qiniu', label: 'work\r\nprimary' },
      { key: 'ZHIPU_KEY', value: 'zp-test', platform: 'zhipu', label: 'Zhipu Key' },
    ]);
  });

  it('parses CSV format without header', () => {
    const csv = 'zhipu,zp-test,Zhipu Key\n';
    expect(parseCsv(csv)).toEqual([
      { key: 'ZHIPU_KEY', value: 'zp-test', platform: 'zhipu', label: 'Zhipu Key' },
    ]);
  });

  it('parses the base_url column that makes a custom row importable', () => {
    const csv = 'platform,key,label,base_url\n"custom","sk-local","LM Studio","http://192.168.1.5:1234/v1"\n';
    expect(parseCsv(csv)).toEqual([
      { key: 'CUSTOM_KEY', value: 'sk-local', platform: 'custom', label: 'LM Studio', baseUrl: 'http://192.168.1.5:1234/v1' },
    ]);
  });

  // RFC 4180 quoting: the CSV export quotes every cell and doubles quotes in
  // labels, so a label with a comma or a quote is routine. The old single
  // regex could not represent those lines and silently dropped the whole row.
  it('parses quoted labels containing commas and escaped quotes', () => {
    const csv = 'platform,key,label,base_url\n' +
      '"qiniu","qn-abc","work, primary",""\n' +
      '"zhipu","zp-test","say ""hi""",""\n';
    expect(parseCsv(csv)).toEqual([
      { key: 'QINIU_KEY', value: 'qn-abc', platform: 'qiniu', label: 'work, primary' },
      { key: 'ZHIPU_KEY', value: 'zp-test', platform: 'zhipu', label: 'say "hi"' },
    ]);
  });

  it('strips the formula-guard quote from base_url as well as the label', () => {
    // What GET /api/keys/export?format=csv writes when a custom endpoint's
    // base_url opens with '=' — the importer has to undo the guard on the
    // fourth column too, or the endpoint re-imports as a broken "'=..." URL.
    const csv = 'platform,key,label,base_url\n' +
      '"custom","sk-local","\'=HYPERLINK(""x"")","\'=HYPERLINK(""http://evil"")"\n';
    const rows = parseCsv(csv);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.label).toBe('=HYPERLINK("x")');
    expect(rows[0]!.baseUrl).toBe('=HYPERLINK("http://evil")');
  });

  it('round-trips a full export through parseKeysFromFile', () => {
    // Exactly what GET /api/keys/export?format=csv writes for three keys.
    const csv = 'platform,key,label,base_url\n' +
      '"qiniu","qn-abc","work, primary",""\n' +
      '"custom","sk-local","say ""hi""","http://192.168.1.5:1234/v1"\n';
    const result = parseKeysFromFile(csv, 'myfreeapi-keys.csv');
    expect(result.skipped).toEqual([]);
    expect(result.keys.map(k => k.platform)).toEqual(['qiniu', 'custom']);
    expect(result.keys[1]!.baseUrl).toBe('http://192.168.1.5:1234/v1');
    // Labels survive the round trip: rawKey's name half is what the import
    // route stores as the key label, so an export/import cycle used to
    // rename every key to the generated QINIU_KEY / CUSTOM_KEY.
    expect(result.keys[0]!.rawKey).toBe('work, primary=qn-abc');
    expect(result.keys[1]!.rawKey).toBe('say "hi"=sk-local');
  });

  it('handles export JSON via parseKeysFromFile', () => {
    const exportJson = JSON.stringify({
      version: 1,
      exportedAt: '2026-07-06T12:00:00Z',
      source: 'myfreeapi',
      keys: [
        { platform: 'tokenhub', key: 'th-test', label: 'TokenHub Key' },
      ],
    });
    const result = parseKeysFromFile(exportJson, 'myfreeapi-keys.json');
    expect(result.keys).toHaveLength(1);
    expect(result.keys[0]).toEqual({ rawKey: 'TokenHub Key=th-test', prefix: 'TOKENHUB_', platform: 'tokenhub', label: 'TokenHub Key' });
  });

  it('handles CSV via parseKeysFromFile', () => {
    const csv = 'platform,key,label\n"teleai","tl-test","TeleAI Key"\n';
    const result = parseKeysFromFile(csv, 'myfreeapi-keys.csv');
    expect(result.keys).toHaveLength(1);
    // The CSV label wins over the generated name, matching the export JSON
    // path above: the import route stores the rawKey name as the label.
    expect(result.keys[0]).toEqual({ rawKey: 'TeleAI Key=tl-test', prefix: 'TELEAI_', platform: 'teleai', label: 'TeleAI Key' });
  });
});
