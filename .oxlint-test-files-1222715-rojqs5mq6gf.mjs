export default { meta: { name: "visited" }, rules: { file: { create(context) {
    return { Program(node) { context.report({ node, message: "visited" }); } };
  } } } };
