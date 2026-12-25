import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  parseClaudeLocalConfig,
  parseCliModelListOutput,
  parseCodexModelsCache,
  parseGrokConfigToml,
  parseKimiConfigToml,
  parseMuseSettingsJson,
  parseOpencodeConfigJson,
  parsePiCustomModelsJson
} from './model-discovery'

describe('chat/model-discovery parsers', () => {
  it('parses agy models output with optional ANSI colors', () => {
    const out = [
      '\x1b[32mAvailable models:\x1b[0m',
      '  * gemini-4-neon  (Gemini 4 Neon)',
      '    gemini-4-carbon',
      '    gemini-pro-orchestrator'
    ].join('\n')
    const res = parseCliModelListOutput(out, 'antigravity')
    assert.deepEqual(
      res.models.map((m) => m.id),
      ['gemini-4-neon', 'gemini-4-carbon', 'gemini-pro-orchestrator']
    )
    assert.equal(res.currentModel, 'gemini-4-neon')
  })

  it('parses grok models output and config.toml', () => {
    const res = parseCliModelListOutput('grok-4.7 (current)\ngrok-4.6\ngrok-4.5\n', 'grok')
    assert.ok(res.models.some((m) => m.id === 'grok-4.7'))
    assert.ok(res.models.some((m) => m.id === 'grok-4.6'))
    assert.ok(res.models.some((m) => m.id === 'grok-4.5'))

    const cfg = parseGrokConfigToml('model = "grok-4.7"\nreasoning_effort = "high"\n')
    assert.equal(cfg.currentModel, 'grok-4.7')
  })

  it('parses opencode models output and config.json', () => {
    const res = parseCliModelListOutput(
      'anthropic/claude-opus-5-6\nopenai/gpt-6.3-astra\ngoogle/gemini-4-neon\n',
      'opencode'
    )
    assert.equal(res.models.length, 3)
    assert.equal(res.models[0]?.id, 'anthropic/claude-opus-5-6')

    const cfg = parseOpencodeConfigJson(
      JSON.stringify({ model: 'anthropic/claude-opus-5-6' })
    )
    assert.equal(cfg.currentModel, 'anthropic/claude-opus-5-6')
  })

  it('parses cursor-agent --list-models output', () => {
    const res = parseCliModelListOutput(
      'Available models:\n  composer-2.5 - Composer 2.5 (default)\n  claude-opus-5-6 - Claude Opus 5.6\n',
      'cursor'
    )
    assert.deepEqual(
      res.models.map((m) => m.id),
      ['composer-2.5', 'claude-opus-5-6']
    )
  })

  it('parses muse exec --list-models output and settings.json', () => {
    const res = parseCliModelListOutput('muse-wonder-1.0 (default)\nmuse-spark-1.3\n', 'muse')
    assert.deepEqual(
      res.models.map((m) => m.id),
      ['muse-wonder-1.0', 'muse-spark-1.3']
    )

    const cfg = parseMuseSettingsJson(JSON.stringify({ model: 'muse-wonder-1.0' }))
    assert.equal(cfg.currentModel, 'muse-wonder-1.0')
  })

  it('parses pi custom models.json and kimi config.toml', () => {
    const piCustom = parsePiCustomModelsJson(
      JSON.stringify({
        providers: {
          custom: {
            models: [{ id: 'my-coder-v2', name: 'My Coder v2', reasoning: true }]
          }
        }
      })
    )
    assert.equal(piCustom.length, 1)
    assert.equal(piCustom[0]?.id, 'custom/my-coder-v2')

    const kimiCfg = parseKimiConfigToml('default_model = "k3.2-flash"\n')
    assert.equal(kimiCfg.currentModel, 'k3.2-flash')
  })

  it('parses codex models_cache.json and claude settings.json', () => {
    const cache = JSON.stringify({
      models: [
        { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3 Astra', visibility: 'list' },
        { slug: 'internal-hidden', visibility: 'hide' }
      ]
    })
    const codex = parseCodexModelsCache(cache)
    assert.deepEqual(
      codex.models.map((m) => m.id),
      ['gpt-6.3-astra']
    )

    const claude = parseClaudeLocalConfig(
      JSON.stringify({ model: 'claude-opus-5-6', effortLevel: 'high' })
    )
    assert.equal(claude.currentModel, 'claude-opus-5-6')
    assert.equal(claude.currentEffort, 'high')
  })
})
