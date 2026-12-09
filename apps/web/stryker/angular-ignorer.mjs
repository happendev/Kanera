// Stryker ignorer for the web app. It skips code the Angular compiler reads statically, where a
// mutant breaks the AOT compile outright (for example a mutated `styles` string in @Component),
// and translated copy, where blanking a `$localize` string tests wording rather than behaviour.

// Signal APIs that must be the direct initializer of a class field for the compiler to see them.
const signalInitializers = new Set([
  "input",
  "output",
  "model",
  "viewChild",
  "viewChildren",
  "contentChild",
  "contentChildren",
  "outputFromObservable",
]);

function signalInitializerName(callee) {
  if (callee.type === "Identifier") return callee.name;
  // input.required(), viewChild.required(), ...
  if (callee.type === "MemberExpression" && callee.object.type === "Identifier" && !callee.computed) {
    return callee.object.name;
  }
  return undefined;
}

/** @type {{ shouldIgnore(path: any): string | undefined }} */
const angularIgnorer = {
  shouldIgnore(path) {
    if (path.isTaggedTemplateExpression() && path.node.tag.type === "Identifier" && path.node.tag.name === "$localize") {
      return "Translated copy";
    }
    if (path.isDecorator()) {
      return "Angular decorator metadata is compiled statically";
    }
    // Shared component styles (ANCHORED_HOST_STYLES, ...) are resolved into `styles: [...]` at
    // compile time, so they follow the same rule as the decorator that references them.
    if (
      path.isVariableDeclarator() &&
      path.node.id.type === "Identifier" &&
      /_STYLES$/.test(path.node.id.name) &&
      (path.parentPath?.parentPath?.isProgram() || path.parentPath?.parentPath?.isExportNamedDeclaration())
    ) {
      return "Component styles are compiled statically";
    }
    if (
      path.isCallExpression() &&
      (path.parentPath?.isClassProperty() || path.parentPath?.isClassPrivateProperty()) &&
      path.parentPath.node.value === path.node &&
      signalInitializers.has(signalInitializerName(path.node.callee))
    ) {
      return "Angular signal queries and inputs are compiled statically";
    }
    return undefined;
  },
};

export const strykerPlugins = [{ kind: "Ignore", name: "angular", value: angularIgnorer }];
