/**
 * AP-REBUILD-01 C1: key terms not worth showing to students, decided when a pack is read (stored packs stay as they
 * are). A term the course team added or edited is never weak. Otherwise a term is weak when:
 *
 * - `common_word`: it is one everyday word ("People", "Recognition", "Datos"; "Good" and the like always), unless the document treats it as a topic:
 *   it is defined in a glossary section, or a module or section title names it;
 * - `not_a_definition`: its text does not say what the term is. A real definition opens with a noun phrase that is then
 *   narrowed down ("a chart that…", "the process of…"), an activity ("choosing the columns…"), what the term does
 *   ("converts text…"), or an acronym's long form. An order to the reader ("Show employers…"), a sentence about somebody
 *   else ("Analysts sometimes combine…") or an observation ("The badge never expires…") is none of these.
 *
 * Deterministic word rules, English and Spanish; no model.
 */
import { bareOf, initialsMatch, isAcronym, isGlossaryTitle, stripConnector } from './content.js';
import { containsPhrase, fold } from './text.js';
import type { KeyTerm, Module } from './types.js';

export type WeakReason = 'common_word' | 'not_a_definition';

const set = (words: string) => new Set(words.split(/\s+/).filter(Boolean).map(fold));

/** Everyday words that name nothing to study on their own. Words that are usually subject terms are left out. */
const COMMON_WORDS = set(`
  people person man woman child family friend group team member user customer client student teacher worker employee manager
  company business organization organisation office place area region country city world life day week month year time hour
  minute moment date number amount part piece side end beginning start point line list set type kind form example case way
  thing object item fact idea reason result answer question problem solution issue change difference name word sentence text
  letter page book document file note message email phone computer screen machine device tool app application program programme
  website internet web link image picture photo video sound music game movie car house home room door water food money price
  cost value quality level size speed power energy light colour color shape rule step stage phase task job work action activity
  event plan goal objective purpose aim project process method system model data information knowledge skill experience training
  learning practice test exam course lesson class module unit chapter section summary overview introduction conclusion report
  benefit advantage disadvantage limit limitation chance choice option decision opinion view feeling need use help support
  service product market industry science research study history culture language health safety recognition portability validity
  ability importance success failure mistake effort attention interest future past present today other others everyone someone
  something technology innovation creativity communication collaboration resource resources material content topic subject
  persona personas hombre mujer nino familia amigo grupo equipo miembro usuario cliente estudiante alumno profesor docente
  trabajador empleado gerente empresa negocio organizacion oficina lugar area region pais ciudad mundo vida dia semana mes ano
  tiempo hora minuto momento fecha numero cantidad parte pieza lado fin inicio comienzo punto linea lista conjunto tipo clase
  forma ejemplo caso manera cosa objeto elemento hecho idea razon resultado respuesta pregunta problema solucion cambio
  diferencia nombre palabra frase oracion texto letra pagina libro documento archivo nota mensaje correo telefono computadora
  ordenador pantalla maquina dispositivo herramienta aplicacion programa sitio internet web enlace imagen foto video sonido
  musica juego pelicula auto coche casa cuarto puerta agua comida dinero precio costo coste valor calidad nivel tamano velocidad
  poder energia luz color regla paso etapa fase tarea trabajo accion actividad evento plan meta objetivo proposito proyecto
  proceso metodo sistema modelo dato datos informacion conocimiento habilidad experiencia capacitacion entrenamiento aprendizaje
  practica prueba examen curso leccion modulo unidad capitulo seccion resumen introduccion conclusion informe beneficio ventaja
  desventaja limite limitacion oportunidad eleccion opcion decision opinion necesidad uso ayuda apoyo servicio producto mercado
  industria ciencia investigacion estudio historia cultura idioma lenguaje salud seguridad reconocimiento portabilidad validez
  capacidad importancia exito fracaso error esfuerzo atencion interes futuro pasado presente hoy otro otros todos alguien algo
  tecnologia innovacion creatividad comunicacion colaboracion recurso recursos material contenido tema asunto
`);
/** Words that judge, count, order or link ("Good", "Next", "Important"): never a term, whatever the document titles. */
const JUNK_WORDS = set(`
  good bad better best worse worst great nice poor right wrong true false yes no maybe ok okay new old young big small large little
  long short high low fast slow easy hard simple complex difficult important necessary useful possible common special general specific
  main real full empty open closed free first second third last next previous final more most less least much many few all none
  some any each every other another same different here there above below before after then now later soon today tomorrow yesterday
  always never often sometimes usually however therefore moreover furthermore finally also instead otherwise please thanks welcome
  congratulations hello note tip warning attention remember think imagine try look see click start stop begin end continue
  i we you he she it they me us them this that these those who what when where why how which one two three four five
  bueno buena buenos buenas malo mala mejor mejores peor peores gran grande grandes pequeno pequena nuevo nueva viejo vieja correcto
  correcta incorrecto verdadero falso si no quizas largo corto alto alta bajo baja rapido lento facil dificil simple complejo
  importante necesario util posible comun especial principal real lleno vacio abierto cerrado gratis primero primera segundo segunda
  tercero ultimo ultima siguiente anterior final mas menos mucho muchos pocos todos ninguno algunos cada mismo misma diferente
  diferentes aqui alli arriba abajo antes despues entonces ahora luego pronto ayer manana siempre nunca frecuentemente finalmente
  ademas tambien gracias bienvenido bienvenidos felicitaciones hola nota consejo advertencia recuerda piensa imagina intenta mira
  yo nosotros usted ustedes ellos ellas esto eso quien que cuando donde por como cual uno dos tres cuatro cinco
`);

/** Words that narrow a noun phrase down: once one is reached, the text defines ("a chart that…", "the delay between…"). */
const NARROWING = set(`
  that which who whom whose where when of for in on at to with from by between among into about under over within without
  through across against inside outside near above below behind before after during used using designed made built kept given taken known called based
  que cual cuales cuyo cuya donde cuando de del para en con por entre sobre sin desde hacia al mediante segun usado usada
  usados usadas disenado disenada hecho hecha basado basada conocido conocida
`);
/** Before any narrowing word, these show a sentence about something, not a definition: adverbs and finite verbs. */
const STATEMENT = set(`
  never always often sometimes usually generally typically rarely also first then now still already
  is are was were be been can could will would may might must should has have had do does did gives give takes take makes make
  helps help allows allow lets let works needs need keeps keep shows show tells tell says say becomes become goes go comes come
  expires learns uses finds gets get starts stops grows changes happens means
  nunca siempre suele suelen tambien primero luego ya todavia es son era eran fue fueron puede pueden debe deben tiene tienen
  hay da dan hace hacen ayuda ayudan permite permiten necesita necesitan mantiene muestra dice vence caduca funciona usa usan
`);
const DETERMINER = set(`
  the a an this these those that your our their its his her my some many each every several any all
  el la los las un una unos unas este esta estos estas ese esa esos esas su sus tu tus mi nuestro nuestra cada algunos algunas
  varios varias muchos muchas
`);
/** After these, a second determiner belongs to the same noun phrase ("the times and the heights", "all the values"). */
const JOINING = set('and or nor both all half than as y o e u ni ambos todo toda todos todas como');
/** Openings that address the reader, point elsewhere or speak of "some", "many"…: never what the term is. */
const NOT_AN_OPENING = set(`
  you your we our i my he she they it there here some many most several few if because although while
  tu tus usted ustedes nosotros nuestro nuestra yo mi mis ellos ellas esto eso hay aqui algunos algunas
  muchos muchas varios varias pocos pocas si porque aunque mientras
`);
/** Orders to the reader ("Show employers…"). Spanish "usa", "muestra" are left out: they also say what a term does. */
const ORDER = set(`
  show add get give keep make use try ask take put choose click open go see learn remember let find create build check write
  read run tell look stop start avoid follow bring turn set plan think imagine consider note define provide select apply review
  prepare gather share download visit enter press save send
  haz ten pon recuerda piensa imagina intenta elija elige agregue anada escriba abra visite descargue comparta revise
`);
/** What a term does ("Converts text…", "Convierte un texto…"): the term itself is the subject. */
const FUNCTION_VERB = set(`
  uses converts turns helps lets allows makes creates gives shows measures compares predicts detects finds sorts groups stores
  tracks checks reads writes learns combines describes explains states identifies protects connects
  usa utiliza convierte transforma permite ayuda crea genera muestra mide compara predice detecta busca ordena agrupa guarda
  revisa lee escribe aprende imita combina describe explica indica identifica protege conecta
`);

/** Words that only Spanish text has: with one of them, "a" is the preposition ("ayuda a…"), else the English article. */
const SPANISH = set('el la los las un una unos unas del que en con por para y se su sus es al');

const singular = (word: string) => [word, word.replace(/s$/, ''), word.replace(/es$/, '')];

/** Whether `text` says what `term` is (see the file comment). */
export function isRealDefinition(term: string, text: string): boolean {
  const definition = stripConnector(text).trim();
  const bare = bareOf(term);
  if (isAcronym(bare) && initialsMatch(bare, definition.replace(/[.,;:]+$/, ''))) return true;
  const tokens = definition.split(/\s+/).map((token) => ({ word: fold(token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')), comma: /,$/.test(token) }));
  const first = tokens[0]?.word ?? '';
  const second = tokens[1]?.word ?? '';
  if (!first || NOT_AN_OPENING.has(first)) return false;
  // "Use of …" is a noun; "Use the …" is an order.
  if (ORDER.has(first) && second !== 'of') return false;
  if (FUNCTION_VERB.has(first)) return true;
  if (STATEMENT.has(first)) return false;
  // An activity: "to stop…", "choosing…", "examinar…".
  if (first === 'to' || (first.length > 3 && /(?:ing|[aei]r)$/.test(first))) return true;
  const spanish = tokens.some(({ word }) => SPANISH.has(word));
  for (let index = 1; index < tokens.length; index += 1) {
    const { word } = tokens[index]!;
    if (NARROWING.has(word) || (spanish && word === 'a')) return true;
    if (STATEMENT.has(word)) return false;
    const before = tokens[index - 1]!;
    // "the time the lens takes…", "the message a keeper leaves…": the noun is narrowed down without "that".
    if (index === 2 && DETERMINER.has(word) && /^(?:the|an?)$/.test(first)) return true;
    if (DETERMINER.has(word) && !before.comma && !JOINING.has(before.word)) return false;
  }
  return true;
}

/** Why a key term is hidden from students, or null when it is shown. `topics` are the module's and sections' titles. */
export function weakTermReason(term: Pick<KeyTerm, 'term' | 'definition' | 'edited' | 'origin'>, context: { topics: readonly string[]; glossary: boolean }): WeakReason | null {
  if (term.origin === 'team' || term.edited) return null;
  const bare = bareOf(term.term).trim();
  if (!/\s/.test(bare) && !isAcronym(bare) && JUNK_WORDS.has(fold(bare))) return 'common_word';
  if (!/\s/.test(bare) && !isAcronym(bare) && singular(fold(bare)).some((word) => COMMON_WORDS.has(word))) {
    if (!context.glossary && !context.topics.some((title) => containsPhrase(title, bare))) return 'common_word';
  }
  return isRealDefinition(term.term, term.definition) ? null : 'not_a_definition';
}

/** What the rule needs of a module. */
export type TermModule = Pick<Module, 'title' | 'keyTerms'> & { sections: ReadonlyArray<Pick<Module['sections'][number], 'id' | 'title' | 'chapter'>> };
/** The module's weak key terms with the reason of each. */
export function weakTerms(module: TermModule): Map<string, WeakReason> {
  const topics = [module.title, ...module.sections.flatMap((section) => [section.title ?? [], section.chapter ?? []].flat())];
  const glossaries = new Set(module.sections.filter((section) => isGlossaryTitle(section.title)).map((section) => section.id));
  const out = new Map<string, WeakReason>();
  for (const term of module.keyTerms) {
    const reason = weakTermReason(term, { topics, glossary: glossaries.has(term.sectionId) });
    if (reason) out.set(term.id, reason);
  }
  return out;
}
