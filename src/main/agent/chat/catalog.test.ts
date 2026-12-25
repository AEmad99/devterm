import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildInitialCatalog,
  getDefaultCommands,
  mergeCommands,
  mergeModels,
  toAgentEffort
} from './catalog'

describe('chat/catalog', () => {
  it('merges live models ahead of presets without duplicates', () => {
    const merged = mergeModels(
      [
        { id: 'gpt-5', label: 'GPT-5 Live' },
        { id: 'custom-model', label: 'Custom Model' }
      ],
      [
        { id: 'gpt-5', label: 'GPT-5 Preset' },
        { id: 'o3', label: 'o3' }
      ]
    )
    assert.deepEqual(
      merged.map((m) => [m.id, m.label]),
      [
        ['gpt-5', 'GPT-5 Live'],
        ['custom-model', 'Custom Model'],
        ['o3', 'o3']
      ]
    )
  })

  it('merges live agent commands ahead of fallbacks and includes built-ins once', () => {
    const merged = mergeCommands(
      [
        { name: '/plan', description: 'Live plan command', source: 'agent' },
        { name: 'my-skill', description: 'Repo skill', source: 'skill' }
      ],
      getDefaultCommands('antigravity')
    )
    const plans = merged.filter((c) => c.name === 'plan')
    assert.equal(plans.length, 1)
    assert.equal(plans[0].description, 'Live plan command')
    assert.ok(merged.some((c) => c.name === 'my-skill' && c.source === 'skill'))
    assert.ok(merged.some((c) => c.name === 'clear' && c.source === 'builtin'))
    assert.ok(merged.some((c) => c.name === 'model' && c.source === 'builtin'))
    assert.ok(merged.some((c) => c.name === 'effort' && c.source === 'builtin'))
  })

  it('maps builtin capabilities into sorted grouped models for devterm', () => {
    const cat = buildInitialCatalog('devterm', {
      providers: [
        { provider: 'anthropic', authenticated: true },
        { provider: 'openai', authenticated: false }
      ],
      models: [
        { provider: 'openai', model: 'gpt-5', context: '400k', maxOutput: '32k', thinking: true, images: true },
        { provider: 'anthropic', model: 'claude-sonnet-4-5', context: '200k', maxOutput: '16k', thinking: true, images: true }
      ]
    })
    assert.equal(cat.models[0].id, 'anthropic/claude-sonnet-4-5')
    assert.equal(cat.models[0].group, 'anthropic (configured)')
    assert.deepEqual(cat.models[0].reasoningLevels, ['off', 'minimal', 'low', 'medium', 'high'])
  })

  it('converts flexible effort levels safely to AgentEffort', () => {
    assert.equal(toAgentEffort('low'), 'low')
    assert.equal(toAgentEffort('xhigh'), 'max')
    assert.equal(toAgentEffort('minimal'), 'low')
    assert.equal(toAgentEffort('off'), undefined)
  })
})
