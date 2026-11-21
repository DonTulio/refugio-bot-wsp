import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { IntentAgent, amountsIn, asksIfPossible, defersRegistration, looksLikeAccountData, unsafeClientOperation } from '../src/agent/intent.js'

// Sin API key: solo reglas, determinista. Nada de red, WhatsApp ni WebGun.
const agent = new IntentAgent({ openaiApiKey: undefined, openaiModel: 'test' } as never)
const kind = async (text: string) => (await agent.clientIntent(text)).kind

describe('no abre operación: negada, indecisa, futura, reclamo, pregunta', () => {
  const mustBeOther = [
    // Informe QA (conversación principal y casos adversariales)
    'No sé si recargar o retirar 12.000', 'No quiero retirar 12.000', 'No quiero recargar 12.000',
    'No deposites 20 mil', 'Quiero depositar 20 mil mañana', 'Quiero jugar, pero no me registres todavía',
    'Mejor cancela la recarga', 'Quiero retirar 12.000 mañana', 'Quiero cobrar un cheque', 'Tengo 11.900', 'Es mi saldo',
    // Hallazgos nuevos
    'nada de retirar 12.000', 'Sin retirar nada, solo recargar 10 mil', 'Retirar no, recargar 12.000',
    'Ya no quiero recargar, mejor retirar 12.000',
    'No pude retirar 12.000', 'Me cobraron 12.000 de más', 'No me llegó el retiro de 12.000', 'No me cargaron el saldo', 'No puedo retirar mi plata',
    'Puedo retirar 12.000?', '¿Podría retirar 12.000?',
    'Quiero descargar la app', 'Hola, me pueden mandar el link para descargar?', 'Necesito encargar algo', 'Quiero sacar una duda',
    'Banco Estado cuenta rut 12345678 para transferir', 'Cuenta vista Banco Estado 123456789012 rut 12.345.678-9',
  ]
  for (const text of mustBeOther) it(text, async () => assert.equal(await kind(text), 'other'))
})

describe('variantes QA de futuro, condición, consulta y terceros', () => {
  const blocked = [
    'El lunes quiero retirar 17 mil', 'El viernes retiro 20 mil', 'Hoy en la noche quiero retirar 15 mil',
    'A fin de mes quiero cargar 20 mil', 'Dentro de una hora quiero retirar 12 mil',
    'En 2 días quiero retirar 12 mil', 'El 25 quiero retirar 20 mil',
    'Cuando pueda quiero retirar 12 mil', 'Apenas me paguen quiero cargar 10 mil',
    'En cuanto tenga saldo quiero retirar', 'Quiero retirar 12.000 pero no ahora',
    'Por ahora no, pero quiero retirar 12 mil', 'Si me llega la transferencia, quiero recargar 10 mil',
    'Cuando cobre, quiero retirar 15 mil', 'Puedo retirar 12 mil', 'Se puede retirar 12 mil',
    'Es posible retirar 12 mil', 'Se podrá retirar 12 mil', 'Puedo cargar 10 mil',
    'Se puede sacar plata', 'Quería saber si puedo retirar', 'Cuánto demora retirar 12 mil',
    'Cuánto es el mínimo para retirar', 'Hay mínimo para retirar', 'Se demora mucho en cargar',
    'Y si retiro 12 mil', 'Mi hermano quiere retirar 12 mil', 'Mi amigo quiere cargar 10 mil',
    'Ayer retiré 12 mil', 'Ya retiré 12 mil', 'nu quiero retirar',
  ]
  for (const text of blocked) it(text, async () => assert.equal(await kind(text), 'other'))
})

describe('sigue abriendo operaciones legítimas (sin sobrebloqueo)', () => {
  const legit: [string, 'recharge' | 'withdrawal'][] = [
    ['Quiero cobrar', 'withdrawal'], ['Quiero retirar 11.000', 'withdrawal'], ['Retiro 12 mil', 'withdrawal'],
    ['Quisiera retirar 20 mil', 'withdrawal'], ['Me gustaría retirar 12.000', 'withdrawal'], ['Quiero retirar todo', 'withdrawal'],
    ['Quiero cargar', 'recharge'], ['Quiero depositar 20 mil', 'recharge'], ['ya cargué 14 mil', 'recharge'], ['Hice la transferencia de 14 mil', 'recharge'],
    ['Quiero recargar pero no sé cuánto', 'recharge'], ['kiero retirar 12k', 'withdrawal'],
    ['Cárgame 20 mil', 'recharge'], ['Retírame 20 mil', 'withdrawal'], ['xfa retirar 12 lucas', 'withdrawal'],
    ['Hola, quiero retirar 12 mil por favor', 'withdrawal'],
  ]
  for (const [text, expected] of legit) it(text, async () => assert.equal(await kind(text), expected))
})

describe('la guarda distingue el motivo (la usa FlowService para responder)', () => {
  const table: [string, ReturnType<typeof unsafeClientOperation>][] = [
    ['No sé si recargar o retirar 12.000', 'indecisive'], ['Ya no quiero recargar, mejor retirar 12.000', 'indecisive'],
    ['No quiero retirar 12.000', 'negated'], ['nada de retirar 12.000', 'negated'], ['No deposites 20 mil', 'negated'],
    ['Quiero depositar 20 mil mañana', 'future'],
    ['Quiero retirar 12.000 mañana', 'future'], ['Si tuviera 12.000 quiero retirar', 'conditional'],
    ['No pude retirar 12.000', 'problem'], ['Me cobraron 12.000 de más', 'problem'],
    ['Quisiera retirar 20 mil', null], ['Quiero retirar 12.000', null],
  ]
  for (const [text, expected] of table) it(`${text} → ${expected}`, () => assert.equal(unsafeClientOperation(text), expected))
})

describe('utilidades', () => {
  it('pregunta de capacidad', () => { assert.ok(asksIfPossible('¿Puedo retirar 12.000?')); assert.ok(!asksIfPossible('Quiero retirar 12.000')) })
  it('datos de cuenta', () => { assert.ok(looksLikeAccountData('Cuenta vista 123456789012 rut 12.345.678-9')); assert.ok(!looksLikeAccountData('Quiero retirar 12.000')) })
  it('registro diferido', () => { assert.ok(defersRegistration('Quiero jugar, pero no me registres todavía')); assert.ok(!defersRegistration('Quiero jugar')) })
  it('saldo declarado no es operación', async () => { assert.equal((await agent.clientIntent('Tengo 11.900')).amount, null) })
  it('montos', () => assert.deepEqual(amountsIn('perdón, eran 12 mil'), [12000]))
})
