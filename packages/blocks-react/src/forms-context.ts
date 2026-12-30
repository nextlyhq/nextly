/**
 * What a page hands its Form blocks (`PageContext.forms`): where the page's
 * forms post, and the shape a form is drawn from, the block's own fields and
 * a provider's alike.
 *
 * @module forms-context
 */

/**
 * What a page's forms post to, and how a form picked from a provider is
 * read (see `PageContext.forms`).
 *
 * @experimental Settles with the form provider contract.
 */
export interface PageForms {
  /** The address every form on the page posts to: the receiver's. */
  readonly action: string;
  /**
   * The document this render draws, as the receiver names it (`page:<id>`,
   * `template:<id>`, `component:<id>`), so a post says which stored form it
   * answers. Absent where the receiver reads no such document: a form drawn
   * there has nothing to post to.
   */
  readonly document?: string;
  /** The same-site path a visitor comes back to once a send is answered. */
  readonly returnTo: string;
  /**
   * A form picked from a provider, as the reader of this page sees it: the
   * public, on a live page. A form that cannot be read is answered as
   * `missing`, and the block then draws nothing.
   */
  describe(form: FormReference): Promise<FormDrawing | FormUnavailableDrawing>;
  /**
   * The page's own way to take its forms' posts, where its route can run
   * one: each form posts to the page it is on, and a send refused there
   * draws the page again with every refused field and the visitor's answers,
   * with or without a script. Absent, forms post to {@link action}, and a
   * refusal names its first refused field alone.
   *
   * A form with a file field always posts to {@link action}.
   *
   * @experimental Settles with the page's own form posts.
   */
  readonly send?: PageFormSend;
}

/**
 * The page's own way to take a post: the server function that takes it, and
 * the address the page is served at, as a browser reaches it.
 *
 * @experimental Settles with the page's own form posts.
 */
export interface PageFormSend {
  readonly action: FormSendAction;
  /** The page's own address, its app's base path included. */
  readonly page: string;
}

/**
 * A server function taking a form's post on its own page: the state the
 * form was last drawn with, and what was posted; what to draw next.
 *
 * @experimental Settles with the page's own form posts.
 */
export type FormSendAction = (
  previous: FormSendState,
  posted: FormData
) => Promise<FormSendState>;

/**
 * What a form's post on its own page came to, as the form draws it. `null`
 * before any post.
 *
 * - `refused`: every field refused, in the order drawn, and what the visitor
 *   sent for each field the form can fill again.
 * - `go`: where the visitor goes now, the receiver's own answer: the form
 *   saying it was sent, closed or failing, or another page, and whether the
 *   send was accepted (`sent`). Only where a script runs; with none, the
 *   page answers with a redirect there.
 *
 * Plain data, since it is written into the page that answers the post.
 *
 * @experimental Settles with the page's own form posts.
 */
export type FormSendState =
  | null
  | {
      readonly kind: "refused";
      readonly refused: readonly FormRefusedAnswer[];
      readonly answers: Readonly<Record<string, readonly string[]>>;
    }
  | {
      readonly kind: "go";
      readonly location: string;
      /**
       * Set where the send was accepted, so the form sends its event
       * (`nextly:form-sent`) before going on; absent for a closed or failing
       * one.
       */
      readonly sent?: true;
    };

/**
 * One field a send was refused for: its place among the fields the form
 * draws, its name, and the reason its form's provider gave.
 *
 * @experimental Settles with the page's own form posts.
 */
export interface FormRefusedAnswer {
  readonly field: number;
  readonly name: string;
  readonly message: string;
}

/**
 * The hidden field a form's own script-run copy posts, so the page answers it
 * with where to go rather than a redirect, which a script-run send would
 * follow without the page's own navigation.
 *
 * @experimental Settles with the page's own form posts.
 */
export const FORM_SCRIPT_FIELD = "_script";

/**
 * A form a block picked from a provider: the provider's id and its own
 * reference to the form.
 *
 * @experimental Settles with the form provider contract.
 */
export interface FormReference {
  readonly provider: string;
  readonly ref: string;
}

/**
 * The controls a drawn form field may be: plain HTML controls.
 *
 * @experimental Settles with the form provider contract.
 */
export type FormFieldKind =
  | "text"
  | "email"
  | "tel"
  | "number"
  | "url"
  | "date"
  | "time"
  | "textarea"
  | "select"
  | "checkbox"
  | "radio"
  | "file"
  | "hidden";

/**
 * One field as the Form block draws it, whoever describes it. The block's
 * own fields and a provider's take this one shape, so both are drawn with
 * the same markup and style parts, and a simple form's answers are checked
 * by the rules it is drawn with.
 *
 * The plugin SDK's `FormFieldDescription` is this shape; the page builder
 * holds the two to agreeing with a type test.
 *
 * @experimental Settles with the form provider contract.
 */
export interface FormFieldDrawing {
  /**
   * The name its answer is sent under; unique within the form. A name
   * starting with `_` is the form receiver's own, and a form naming a field
   * with one is not drawn.
   */
  readonly name: string;
  readonly label: string;
  readonly kind: FormFieldKind;
  readonly required?: boolean;
  /** A line of help under the control. */
  readonly help?: string;
  /** Example text in an empty control; a `select`'s empty first choice. */
  readonly placeholder?: string;
  /**
   * What the control starts with: an option's value, several for a group
   * of checkboxes, `true` for a lone checkbox ticked, or a field's text.
   */
  readonly defaultValue?: string | readonly string[] | boolean;
  /** `false` draws a `select` with no empty first choice. */
  readonly startEmpty?: boolean;
  /** The choices of a `select`, `radio` or `checkbox` field. */
  readonly options?: readonly {
    readonly value: string;
    readonly label: string;
    /** A second line under a radio's or a checkbox's label. */
    readonly description?: string;
    /**
     * A media item drawn above a radio's or a checkbox's label, by id, read
     * as an Image block reads one; its label alone where it can't be read.
     */
    readonly image?: string;
    /** An icon drawn above a radio's or a checkbox's label (`"lucide:star"`). */
    readonly icon?: string;
    readonly keepInPlace?: boolean;
  }[];
  /**
   * How a radio's or a checkbox's choices sit: one under another (`list`,
   * where absent), in two or three columns, or side by side, wrapping.
   *
   * @experimental Settles with the form provider contract.
   */
  readonly layout?: "list" | "2-columns" | "3-columns" | "inline";
  /**
   * A radio's or a checkbox's "Other" choice: drawn last, sending `value`,
   * with its box beside it, always shown, posted under `textName`.
   *
   * @experimental Settles with the form provider contract.
   */
  /**
   * Whether the provider's script puts a radio's or a checkbox's choices in
   * a new order for each visitor; drawn in the order given, kept from sight
   * until ordered, and in sight where no script runs.
   *
   * @experimental Settles with the form provider contract.
   */
  readonly shuffle?: boolean;
  readonly other?: {
    readonly label: string;
    readonly placeholder?: string;
    readonly value: string;
    readonly textName: string;
    /** The most characters the box takes, as its `maxlength`. */
    readonly maxLength?: number;
  };
  /** The file types a `file` field takes. */
  readonly accept?: string;
  /** The largest file, in bytes, a `file` field takes. */
  readonly maxSize?: number;
  /** How many files a `file` field takes; more than one picks several. */
  readonly maxFiles?: number;
  readonly min?: number;
  readonly max?: number;
  readonly pattern?: string;
  /** Opaque values the provider's own script reads, drawn as `data-*`. */
  readonly provider?: Readonly<Record<string, string>>;
  /**
   * A `hidden` field whose provider's script draws something beside it (a
   * bot check's widget, its notice): the block draws an empty element right
   * after it, `data-nx-form-script-room`, whose inside React never hydrates
   * or compares, and the script draws only inside that. A node a script adds
   * anywhere else in the form makes React's hydration fail.
   *
   * @experimental Settles with the form provider contract.
   */
  readonly scriptRoom?: boolean;
  /**
   * Why the server may refuse this field's answer, beside it, once a send
   * with no script comes back refused for it. The form's `refused` words
   * where absent.
   *
   * @experimental Settles with the form provider contract.
   */
  readonly refusal?: string;
  /**
   * The field's share of its row: fields flow in order and share a row while
   * their widths fit; a field with none is full width. Every field is full
   * width while the form is narrower than 640 px.
   *
   * @experimental Settles with the form provider contract.
   */
  readonly width?: "25%" | "33%" | "50%" | "66%" | "75%" | "100%";
}

/**
 * What a visitor sees once a send is accepted.
 *
 * @experimental Settles with the form provider contract.
 */
export type FormAfterSendingDrawing =
  | { readonly kind: "message"; readonly message: string }
  | { readonly kind: "page"; readonly href: string };

/**
 * A provider's form, as the Form block draws it.
 *
 * @experimental Settles with the form provider contract.
 */
export interface FormDrawing {
  readonly ref: string;
  readonly title: string;
  readonly fields: readonly FormFieldDrawing[];
  readonly submitText: string;
  readonly afterSending: FormAfterSendingDrawing;
  readonly encoding: "urlencoded" | "multipart";
  /** A module the provider's form needs, drawn only on pages that draw it. */
  readonly script?: { readonly module: string; readonly reason: string };
  /**
   * The words the block writes itself, in the page's language. Each one
   * absent is drawn in English.
   *
   * @experimental Settles with the form provider contract.
   */
  readonly words?: FormWordsDrawing;
}

/**
 * The words a Form block writes itself, which a provider gives in the
 * page's language.
 *
 * @experimental Settles with the form provider contract.
 */
export interface FormWordsDrawing {
  /** A dropdown's empty first choice, with no placeholder ("Choose…"). */
  readonly choose?: string;
  /** Said to a screen reader after a required field's label ("required"). */
  readonly required?: string;
  /** Above the fields, after the `*` marking required ones ("Required"). */
  readonly requiredNote?: string;
  /** Once a send is accepted, where nothing else was chosen. */
  readonly sent?: string;
  /** Above the form, when some of its answers were refused. */
  readonly invalid?: string;
  /** When the form takes no answers now. */
  readonly closed?: string;
  /** When a send could not be taken for any other reason. */
  readonly error?: string;
  /** Beside a refused field that has no `refusal` of its own. */
  readonly refused?: string;
}

/**
 * Why a provider has no form to draw: it takes no answers now, or there is
 * none by that reference.
 *
 * @experimental Settles with the form provider contract.
 */
export interface FormUnavailableDrawing {
  readonly unavailable: "closed" | "missing";
  /** What a visitor reads in place of a closed form. */
  readonly message?: string;
}
