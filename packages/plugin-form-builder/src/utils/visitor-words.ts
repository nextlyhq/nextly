/**
 * The words a form shows its visitors that the form's author did not write:
 * a dropdown's empty first choice, the required marks, the messages a send
 * comes back to, an "Other" choice's words and the reasons an answer is
 * refused, a file too large for its field among them. Each follows the
 * page's language.
 *
 * The plugin ships them in English, Spanish, French, German, Portuguese,
 * Italian and Dutch. Where a browser says the same thing in its own form
 * checks, the words are the browser's (Chromium's translations of its
 * validation messages), so a visitor reads one voice; the rest follow the
 * register those messages take in each language. A site gives its own words
 * per language in the plugin's `words` option, for any language, and they
 * come before the plugin's, word by word. Words an author saves in the admin
 * (`utils/saved-visitor-words`) come before both.
 *
 * @module utils/visitor-words
 */
import { z } from "zod";

import { DEFAULT_FORM_SETTINGS } from "../config/defaults";

/** Every word a visitor may read that a form's author did not write. */
export interface VisitorWords {
  /** The send button, where the author wrote no words for it. */
  readonly submit: string;
  /** A dropdown's empty first choice, where the author set no placeholder. */
  readonly choose: string;
  /** Said to a screen reader after a required field's label, in brackets. */
  readonly required: string;
  /** Above a form with a required field, after the `*` that marks them. */
  readonly requiredNote: string;
  /** Once a send is accepted, where nothing else was chosen. */
  readonly sent: string;
  /** Above the form, when the server refused some of its answers. */
  readonly invalid: string;
  /** In place of a form that takes no answers now. */
  readonly closed: string;
  /** When a send could not be taken for any other reason. */
  readonly error: string;
  /**
   * Beside a form whose spam check couldn't finish (its script blocked or
   * failed, the check erred, or no answer came), so nothing was sent.
   */
  readonly botCheckFailed: string;
  /** The button beside that message, which runs the check again. */
  readonly botCheckRetry: string;
  /** Beside a refused field that has no reason of its own to give. */
  readonly refused: string;
  /** An "Other" choice's words, where the author wrote none. */
  readonly other: string;
  /** An "Other" choice's box, empty. */
  readonly otherPlaceholder: string;
  /** "Other" picked and its box left empty. */
  readonly otherEmpty: string;
  /** A required set of checkboxes with none ticked. */
  readonly atLeastOne: string;
  /**
   * A set of checkboxes ticked outside the number it asks for, refused:
   * between two numbers, at least one, at most one, and exactly one. Each
   * names its numbers as `{min}` and `{max}`.
   */
  readonly picksRange: string;
  readonly picksAtLeast: string;
  readonly picksAtMost: string;
  readonly picksExactly: string;
  /** The same rule, said under the field's label before anything is ticked. */
  readonly hintRange: string;
  readonly hintAtLeast: string;
  readonly hintAtMost: string;
  readonly hintExactly: string;
  /**
   * A file larger than its field takes, refused: by the server, and by the
   * page's script before it is sent. Names the field's limit as `{size}`.
   */
  readonly fileTooLarge: string;
}

/**
 * The plugin's `words` option, checked: an object of language codes, each
 * holding any of the words by name. Anything else is refused when the plugin
 * is configured, the option named, rather than shown to visitors later.
 */
export function siteVisitorWords(option: unknown): SiteVisitorWords {
  if (option === undefined) return {};
  // Every word the plugin ships is one a site may give, and nothing else.
  const words = z
    .object(
      Object.fromEntries(
        Object.keys(BUILT_IN_VISITOR_WORDS.en).map(key => [
          key,
          z.string().optional(),
        ])
      )
    )
    .strict();
  const parsed = z.record(z.string().trim().min(1), words).safeParse(option);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `formBuilder: words.${issue?.path.join(".") ?? ""} is not valid: ${issue?.message ?? "invalid"}`
    );
  }
  return parsed.data;
}

/** A site's own words, per language code, any of them. */
export type SiteVisitorWords = Readonly<
  Record<string, Partial<Readonly<Record<keyof VisitorWords, string>>>>
>;

/** The plugin's own words, per language it ships. */
export const BUILT_IN_VISITOR_WORDS: Readonly<Record<string, VisitorWords>> = {
  en: {
    // The plugin's own defaults, as a form without words of its own stores them.
    submit: DEFAULT_FORM_SETTINGS.submitButtonText,
    choose: "Choose…",
    required: "required",
    requiredNote: "Required",
    sent: DEFAULT_FORM_SETTINGS.successMessage,
    invalid: "Some answers weren't accepted. Please check them and send again.",
    closed: "This form isn't taking answers right now.",
    error: "Something went wrong. Please try again.",
    botCheckFailed:
      "The spam check couldn't finish, so nothing was sent. Try again.",
    botCheckRetry: "Try again",
    refused: "Please check this answer.",
    other: "Other",
    otherPlaceholder: "Please say",
    otherEmpty: "Please say what your other answer is.",
    atLeastOne: "Please select at least one option",
    picksRange: "Please choose {min} to {max}.",
    picksAtLeast: "Please choose at least {min}.",
    picksAtMost: "Please choose no more than {max}.",
    picksExactly: "Please choose {min}.",
    hintRange: "Choose {min} to {max}.",
    hintAtLeast: "Choose at least {min}.",
    hintAtMost: "Choose up to {max}.",
    hintExactly: "Choose {min}.",
    fileTooLarge: "This file is too large. Please choose one up to {size}.",
  },
  es: {
    submit: "Enviar",
    choose: "Selecciona…",
    required: "obligatorio",
    requiredNote: "Obligatorio",
    sent: "¡Gracias por tu envío!",
    invalid:
      "Algunas respuestas no se han aceptado. Revísalas y vuelve a enviarlas.",
    closed: "Este formulario no acepta respuestas en este momento.",
    error: "Algo ha fallado. Vuelve a intentarlo.",
    botCheckFailed:
      "La comprobación antispam no ha podido terminar, así que no se ha enviado nada. Vuelve a intentarlo.",
    botCheckRetry: "Reintentar",
    refused: "Revisa esta respuesta.",
    other: "Otro",
    otherPlaceholder: "Especifica",
    otherEmpty: "Indica cuál es tu otra respuesta.",
    atLeastOne: "Selecciona al menos una opción.",
    picksRange: "Selecciona entre {min} y {max}.",
    picksAtLeast: "Selecciona al menos {min}.",
    picksAtMost: "Selecciona como máximo {max}.",
    picksExactly: "Selecciona {min}.",
    hintRange: "Elige entre {min} y {max}.",
    hintAtLeast: "Elige al menos {min}.",
    hintAtMost: "Elige hasta {max}.",
    hintExactly: "Elige {min}.",
    fileTooLarge:
      "Este archivo es demasiado grande. Selecciona uno de hasta {size}.",
  },
  fr: {
    submit: "Envoyer",
    choose: "Sélectionnez…",
    required: "obligatoire",
    requiredNote: "Obligatoire",
    sent: "Merci pour votre envoi !",
    invalid:
      "Certaines réponses n'ont pas été acceptées. Veuillez les vérifier et renvoyer le formulaire.",
    closed: "Ce formulaire n'accepte pas de réponses pour le moment.",
    error: "Une erreur s'est produite. Veuillez réessayer.",
    botCheckFailed:
      "La vérification anti-spam n'a pas pu aboutir, rien n'a donc été envoyé. Veuillez réessayer.",
    botCheckRetry: "Réessayer",
    refused: "Veuillez vérifier cette réponse.",
    other: "Autre",
    otherPlaceholder: "Veuillez préciser",
    otherEmpty: "Veuillez préciser votre autre réponse.",
    atLeastOne: "Veuillez sélectionner au moins une option.",
    picksRange: "Veuillez en choisir entre {min} et {max}.",
    picksAtLeast: "Veuillez en choisir au moins {min}.",
    picksAtMost: "Veuillez en choisir {max} au maximum.",
    picksExactly: "Veuillez en choisir {min}.",
    hintRange: "Choisissez-en entre {min} et {max}.",
    hintAtLeast: "Choisissez-en au moins {min}.",
    hintAtMost: "Choisissez-en jusqu'à {max}.",
    hintExactly: "Choisissez-en {min}.",
    fileTooLarge:
      "Ce fichier est trop volumineux. Veuillez choisir un fichier de {size} maximum.",
  },
  de: {
    submit: "Senden",
    choose: "Auswählen…",
    required: "erforderlich",
    requiredNote: "Erforderlich",
    sent: "Vielen Dank für deine Einsendung!",
    invalid:
      "Einige Antworten wurden nicht angenommen. Prüfe sie und sende das Formular erneut.",
    closed: "Dieses Formular nimmt derzeit keine Antworten an.",
    error: "Etwas ist schiefgelaufen. Versuche es noch einmal.",
    botCheckFailed:
      "Die Spam-Prüfung konnte nicht abgeschlossen werden, daher wurde nichts gesendet. Versuche es noch einmal.",
    botCheckRetry: "Erneut versuchen",
    refused: "Prüfe diese Antwort.",
    other: "Andere",
    otherPlaceholder: "Bitte angeben",
    otherEmpty: "Gib deine andere Antwort an.",
    atLeastOne: "Wähle mindestens eine Option aus.",
    picksRange: "Wähle {min} bis {max} aus.",
    picksAtLeast: "Wähle mindestens {min} aus.",
    picksAtMost: "Wähle höchstens {max} aus.",
    picksExactly: "Wähle genau {min} aus.",
    hintRange: "{min} bis {max} auswählen.",
    hintAtLeast: "Mindestens {min} auswählen.",
    hintAtMost: "Bis zu {max} auswählen.",
    hintExactly: "Genau {min} auswählen.",
    fileTooLarge: "Diese Datei ist zu groß. Wähle eine Datei bis {size} aus.",
  },
  pt: {
    submit: "Enviar",
    choose: "Selecione…",
    required: "obrigatório",
    requiredNote: "Obrigatório",
    sent: "Obrigado pelo seu envio!",
    invalid:
      "Algumas respostas não foram aceitas. Verifique-as e envie novamente.",
    closed: "Este formulário não está aceitando respostas no momento.",
    error: "Algo deu errado. Tente novamente.",
    botCheckFailed:
      "A verificação antispam não pôde ser concluída, por isso nada foi enviado. Tente novamente.",
    botCheckRetry: "Tentar novamente",
    refused: "Verifique esta resposta.",
    other: "Outro",
    otherPlaceholder: "Especifique",
    otherEmpty: "Informe qual é a sua outra resposta.",
    atLeastOne: "Selecione pelo menos uma opção.",
    picksRange: "Selecione de {min} a {max}.",
    picksAtLeast: "Selecione pelo menos {min}.",
    picksAtMost: "Selecione no máximo {max}.",
    picksExactly: "Selecione {min}.",
    hintRange: "Escolha de {min} a {max}.",
    hintAtLeast: "Escolha pelo menos {min}.",
    hintAtMost: "Escolha até {max}.",
    hintExactly: "Escolha {min}.",
    fileTooLarge:
      "Este arquivo é muito grande. Selecione um arquivo de até {size}.",
  },
  it: {
    submit: "Invia",
    choose: "Seleziona…",
    required: "obbligatorio",
    requiredNote: "Obbligatorio",
    sent: "Grazie per il tuo invio!",
    invalid:
      "Alcune risposte non sono state accettate. Controllale e invia di nuovo.",
    closed: "Questo modulo non accetta risposte al momento.",
    error: "Si è verificato un errore. Riprova.",
    botCheckFailed:
      "Il controllo antispam non è stato completato, quindi non è stato inviato nulla. Riprova.",
    botCheckRetry: "Riprova",
    refused: "Controlla questa risposta.",
    other: "Altro",
    otherPlaceholder: "Specifica",
    otherEmpty: "Indica qual è la tua altra risposta.",
    atLeastOne: "Seleziona almeno un'opzione.",
    picksRange: "Seleziona da {min} a {max}.",
    picksAtLeast: "Seleziona almeno {min}.",
    picksAtMost: "Seleziona al massimo {max}.",
    picksExactly: "Seleziona {min}.",
    hintRange: "Scegli da {min} a {max}.",
    hintAtLeast: "Scegli almeno {min}.",
    hintAtMost: "Scegli fino a {max}.",
    hintExactly: "Scegli {min}.",
    fileTooLarge:
      "Questo file è troppo grande. Seleziona un file fino a {size}.",
  },
  nl: {
    submit: "Verzenden",
    choose: "Selecteer…",
    required: "verplicht",
    requiredNote: "Verplicht",
    sent: "Bedankt voor je inzending!",
    invalid:
      "Sommige antwoorden zijn niet geaccepteerd. Controleer ze en verstuur het opnieuw.",
    closed: "Dit formulier neemt op dit moment geen antwoorden aan.",
    error: "Er is iets misgegaan. Probeer het opnieuw.",
    botCheckFailed:
      "De spamcontrole kon niet worden voltooid, dus er is niets verzonden. Probeer het opnieuw.",
    botCheckRetry: "Opnieuw proberen",
    refused: "Controleer dit antwoord.",
    other: "Anders",
    otherPlaceholder: "Vul in",
    otherEmpty: "Geef aan wat je andere antwoord is.",
    atLeastOne: "Selecteer ten minste één optie.",
    picksRange: "Selecteer {min} tot {max}.",
    picksAtLeast: "Selecteer er minstens {min}.",
    picksAtMost: "Selecteer er hoogstens {max}.",
    picksExactly: "Selecteer er {min}.",
    hintRange: "Kies {min} tot {max}.",
    hintAtLeast: "Kies er minstens {min}.",
    hintAtMost: "Kies er maximaal {max}.",
    hintExactly: "Kies er {min}.",
    fileTooLarge: "Dit bestand is te groot. Selecteer een bestand tot {size}.",
  },
};

/** A language code as it is compared: lower case, `-` between parts. */
function codeOf(locale: string): string {
  return locale.trim().toLowerCase().replace(/_/g, "-");
}

/**
 * The codes a locale is read under, most exact first: `fr-ca`, then `fr`.
 * No language reads as English, the plugin's own language.
 */
function codesFor(locale: string | undefined): string[] {
  if (locale === undefined || locale.trim() === "") return ["en"];
  const code = codeOf(locale);
  const base = code.split("-")[0] ?? code;
  return base === code ? [code] : [code, base];
}

/** A site's words for `code`, its keys compared as language codes are. */
function siteWordsAt(
  site: SiteVisitorWords,
  code: string
): Partial<Record<keyof VisitorWords, string>> | undefined {
  for (const [key, words] of Object.entries(site)) {
    if (codeOf(key) === code) return words;
  }
  return undefined;
}

/**
 * The words visitors read in `locale`: for each word, the author's saved
 * words for the locale or its base language, then the site's `words` option
 * for either, then the plugin's own for either, then English. A saved word
 * for one language is never read for another.
 */
export function visitorWordsFor(
  locale: string | undefined,
  site: SiteVisitorWords = {},
  saved: SiteVisitorWords = {}
): VisitorWords {
  const codes = codesFor(locale);
  const shipped =
    codes
      .map(code => BUILT_IN_VISITOR_WORDS[code])
      .find(words => words !== undefined) ?? BUILT_IN_VISITOR_WORDS.en;
  // Most decisive first: each layer's exact language, then its base language.
  const own = [saved, site].flatMap(layer =>
    codes.flatMap(code => {
      const words = siteWordsAt(layer, code);
      return words === undefined ? [] : [words];
    })
  );
  const keys = Object.keys(shipped) as (keyof VisitorWords)[];
  return keys.reduce<VisitorWords>((words, key) => {
    // A blank word given is taken as none given.
    const given = own
      .map(each => each[key])
      .find(word => typeof word === "string" && word.trim() !== "");
    return given === undefined ? words : { ...words, [key]: given };
  }, shipped);
}
