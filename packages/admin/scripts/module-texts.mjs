/**
 * What an expression in a built module spells, wherever the build put the text.
 *
 * A bundler is free to leave a constant where it is used, to give it a short
 * name, or to move it to another chunk and import it from there under one more
 * name. This follows each of those to the text, so a check asks for the text
 * and not for the name a build happened to leave.
 *
 * Only names a module declares or imports at its top level are followed, and
 * only to a string, a function or into an object literal. Anything else has no text here,
 * and neither has a name that something nearer declares: a minified build gives
 * a function's parameters the letters it gave the module's constants.
 *
 * @module scripts/module-texts
 */
import { posix } from "node:path";

import { literalText, walk } from "@nextlyhq/module-specifiers/parse-source";

/** The name an import or export specifier spells: an identifier, or a quoted name. */
function specifierName(node) {
  return node.type === "Literal" ? node.value : node.name;
}

/** The variables one statement declares, exported or not. */
function declarationsOf(statement) {
  const declaration =
    statement.type === "ExportNamedDeclaration"
      ? statement.declaration
      : statement;
  return declaration?.type === "VariableDeclaration"
    ? declaration.declarations.filter(({ id }) => id.type === "Identifier")
    : [];
}

/** The function one statement declares, exported or not. */
function functionOf(statement) {
  const declaration =
    statement.type === "ExportNamedDeclaration"
      ? statement.declaration
      : statement;
  return declaration?.type === "FunctionDeclaration" ? declaration : null;
}

function importedName(specifier) {
  if (specifier.type === "ImportNamespaceSpecifier") return "*";
  if (specifier.type === "ImportDefaultSpecifier") return "default";
  return specifierName(specifier.imported);
}

/** Records what one import statement brings into the module. */
function readImport(file, statement, scope) {
  const from = posix.join(posix.dirname(file), statement.source.value);
  for (const specifier of statement.specifiers) {
    const name = importedName(specifier);
    scope.locals.set(specifier.local.name, { file: from, name });
  }
}

/** Records the names one `export` statement gives, of this module or another. */
function readExport(file, statement, scope) {
  const from = statement.source
    ? posix.join(posix.dirname(file), statement.source.value)
    : null;
  for (const { local, exported } of statement.specifiers) {
    scope.exports.set(specifierName(exported), {
      file: from,
      name: specifierName(local),
    });
  }
  const declared = functionOf(statement);
  for (const { id } of [
    ...declarationsOf(statement),
    ...(declared ? [declared] : []),
  ]) {
    scope.exports.set(id.name, { file: null, name: id.name });
  }
}

/** A module's top-level names: what each is, and what the module exports. */
function scopeOf(file, program) {
  const scope = { locals: new Map(), exports: new Map() };
  for (const statement of program.body) {
    for (const { id, init } of declarationsOf(statement)) {
      if (init) scope.locals.set(id.name, { node: init });
    }
    const declared = functionOf(statement);
    if (declared) scope.locals.set(declared.id.name, { node: declared });
    if (statement.type === "ImportDeclaration") {
      readImport(file, statement, scope);
    }
    if (statement.type === "ExportNamedDeclaration") {
      readExport(file, statement, scope);
    }
  }
  return scope;
}

/** The names a declaration's or a parameter's pattern gives: `a`, `{ x: [a = 1] }`, `...a`. */
function patternNames(pattern) {
  switch (pattern?.type) {
    case "Identifier":
      return [pattern.name];
    case "AssignmentPattern":
      return patternNames(pattern.left);
    case "RestElement":
      return patternNames(pattern.argument);
    case "ArrayPattern":
      return pattern.elements.flatMap(patternNames);
    case "ObjectPattern":
      return pattern.properties.flatMap(property =>
        patternNames(property.value ?? property)
      );
    default:
      return [];
  }
}

const FUNCTION =
  /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/;

/** The names statements declare for the block they stand in, `var` aside: it belongs to the function. */
function blockNames(statements) {
  return statements.flatMap(statement => {
    if (/^(Function|Class)Declaration$/.test(statement?.type)) {
      return patternNames(statement.id);
    }
    return statement?.type === "VariableDeclaration" && statement.kind !== "var"
      ? statement.declarations.flatMap(({ id }) => patternNames(id))
      : [];
  });
}

/** The names `var` declares anywhere in a function, but for those of a further one. */
function varNames(scope) {
  const names = [];
  walk(scope, node => {
    if (node.type === "VariableDeclaration" && node.kind === "var") {
      names.push(...node.declarations.flatMap(({ id }) => patternNames(id)));
    }
    return node === scope || !FUNCTION.test(node.type);
  });
  return names;
}

/** The names a node declares for what stands in it: none where it is no scope of its own. */
function ownNames(node) {
  switch (node.type) {
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
      return [
        ...patternNames(node.id),
        ...node.params.flatMap(patternNames),
        ...varNames(node),
      ];
    case "BlockStatement":
      return blockNames(node.body);
    case "StaticBlock":
      return [...blockNames(node.body), ...varNames(node)];
    case "SwitchStatement":
      return node.cases.flatMap(({ consequent }) => blockNames(consequent));
    case "ForStatement":
      return blockNames([node.init]);
    case "ForInStatement":
    case "ForOfStatement":
      return blockNames([node.left]);
    case "CatchClause":
      return patternNames(node.param);
    case "ClassDeclaration":
    case "ClassExpression":
      return patternNames(node.id);
    default:
      return [];
  }
}

/** The name an expression starts with: `a` of `a`, `a.b` and `(a).b`. */
function firstName(node) {
  if (node.type === "ParenthesizedExpression")
    return firstName(node.expression);
  if (node.type === "MemberExpression") return firstName(node.object);
  return node.type === "Identifier" ? node.name : null;
}

/** The property `name` of an object literal, as an expression, or undefined. */
function propertyOf(object, name) {
  return object.properties.find(
    property =>
      property.type === "Property" &&
      !property.computed &&
      (property.key.name ?? property.key.value) === name
  )?.value;
}

/** The name a member read asks for: `a.b`, or `a["b"]`. */
function memberName({ computed, property }) {
  return computed ? literalText(property) : property.name;
}

/**
 * A reader over `modules` (each module's syntax tree by its file, as the
 * specifiers between them name it). Asked of an expression in a file, with the
 * nodes above it, it answers the expression its names lead to (`valueOf`) or
 * the text that spells (`textOf`), or null.
 */
export function moduleReader(modules) {
  const scopes = new Map();
  const scopeFor = file => {
    if (!scopes.has(file)) {
      const program = modules.get(file);
      scopes.set(file, program ? scopeOf(file, program) : null);
    }
    return scopes.get(file);
  };

  /** What `name` leads to in `file`: an expression and its file, or a whole module (`*`). */
  function lookUp(file, name, exported, passed) {
    const step = `${file} ${name} ${String(exported)}`;
    // A chain of names that comes back to itself leads to nothing.
    if (passed.has(step)) return null;
    passed.add(step);
    if (name === "*") return { module: file };
    const scope = scopeFor(file);
    const found = (exported ? scope?.exports : scope?.locals)?.get(name);
    if (!found) return null;
    if (found.node) return follow(file, found.node, passed);
    return found.file === null
      ? lookUp(file, found.name, false, passed)
      : lookUp(found.file, found.name, true, passed);
  }

  /** `node` with the names in it followed as far as they lead. */
  function follow(file, node, passed) {
    if (node.type === "ParenthesizedExpression") {
      return follow(file, node.expression, passed);
    }
    if (node.type === "Identifier") {
      return lookUp(file, node.name, false, passed);
    }
    if (node.type !== "MemberExpression") return { file, node };
    const name = memberName(node);
    const object = name === null ? null : follow(file, node.object, passed);
    if (!object) return null;
    if (object.module) return lookUp(object.module, name, true, passed);
    const value =
      object.node.type === "ObjectExpression"
        ? propertyOf(object.node, name)
        : undefined;
    return value ? follow(object.file, value, passed) : null;
  }

  const declaredIn = new WeakMap();
  /** Whether a scope around the expression, below the module's own, declares `name`. */
  function isHidden(name, ancestors) {
    return ancestors.some(node => {
      if (!declaredIn.has(node)) declaredIn.set(node, new Set(ownNames(node)));
      return declaredIn.get(node).has(name);
    });
  }

  function valueOf(file, node, ancestors) {
    if (isHidden(firstName(node), ancestors)) return null;
    return follow(file, node, new Set())?.node ?? null;
  }

  return {
    valueOf,
    textOf(file, node, ancestors) {
      const value = valueOf(file, node, ancestors);
      return value && literalText(value);
    },
  };
}
