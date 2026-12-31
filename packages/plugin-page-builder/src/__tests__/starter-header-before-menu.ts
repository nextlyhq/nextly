/**
 * The starter header as sites seeded before the header held a Menu store it,
 * frozen: a list of the pages collection between the site's name and
 * "Contact us". No code makes it any more; tests use it to stand for the
 * starter headers those sites keep, which nothing rewrites.
 *
 * `starter-documents.test.ts` pins its hash to what those sites hold.
 *
 * @module __tests__/starter-header-before-menu
 */
import type { BlockDocument } from "@nextlyhq/blocks-engine";

/** The pre-Menu starter header, its list reading `pagesCollection`. */
export function headerBeforeTheMenu(pagesCollection: string): BlockDocument {
  return {
    formatVersion: 1,
    kind: "component",
    nodes: [
      {
        id: "starter-header",
        type: "core/section",
        version: 1,
        props: {
          as: "header",
          contained: true,
        },
        styles: {
          base: {
            base: {
              backgroundColor: {
                $token: "color.background",
              },
              padding: {
                blockStart: {
                  $token: "space.stack",
                },
                blockEnd: {
                  $token: "space.stack",
                },
                inlineStart: {
                  $token: "space.gutter",
                },
                inlineEnd: {
                  $token: "space.gutter",
                },
              },
              border: {
                width: {
                  blockStart: "0",
                  blockEnd: "1px",
                  inlineStart: "0",
                  inlineEnd: "0",
                },
                style: "solid",
                color: {
                  $token: "color.border",
                },
              },
            },
          },
        },
        slots: {
          children: [
            {
              id: "starter-header-bar",
              type: "core/box",
              version: 1,
              props: {
                as: "div",
                contained: false,
              },
              styles: {
                base: {
                  base: {
                    display: "flex",
                    flexDirection: "row",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: {
                      $token: "space.columns",
                    },
                    justifyContent: "space-between",
                  },
                },
              },
              slots: {
                children: [
                  {
                    id: "starter-header-start",
                    type: "core/box",
                    version: 1,
                    props: {
                      as: "div",
                      contained: false,
                    },
                    styles: {
                      base: {
                        base: {
                          display: "flex",
                          flexDirection: "row",
                          flexWrap: "wrap",
                          alignItems: "center",
                          gap: {
                            $token: "space.columns",
                          },
                        },
                      },
                    },
                    slots: {
                      children: [
                        {
                          id: "starter-header-name",
                          type: "core/button",
                          version: 1,
                          props: {
                            label: "Your site name",
                            href: "/",
                          },
                          bindings: {
                            label: {
                              $bind: "applicationName",
                              source: "site",
                              fallback: "Your site name",
                            },
                          },
                          styles: {
                            base: {
                              base: {
                                backgroundColor: "transparent",
                                color: {
                                  $token: "color.text",
                                },
                                padding: {
                                  blockStart: "0",
                                  blockEnd: "0",
                                  inlineStart: "0",
                                  inlineEnd: "0",
                                },
                                fontWeight: 700,
                              },
                            },
                          },
                        },
                        {
                          id: "starter-header-pages",
                          type: "core/collection-loop",
                          version: 1,
                          props: {
                            collection: pagesCollection,
                            sort: "createdAt",
                            limit: 5,
                            as: "div",
                            contained: false,
                          },
                          styles: {
                            base: {
                              base: {
                                display: "flex",
                                flexDirection: "row",
                                flexWrap: "wrap",
                                alignItems: "center",
                                gap: {
                                  $token: "space.stack",
                                },
                              },
                            },
                          },
                          slots: {
                            children: [
                              {
                                id: "starter-header-pages-link",
                                type: "core/button",
                                version: 1,
                                props: {
                                  label: "Page",
                                  entryCollection: pagesCollection,
                                },
                                bindings: {
                                  label: {
                                    $bind: "title",
                                    source: "item",
                                    fallback: "Page",
                                  },
                                  entryId: {
                                    $bind: "id",
                                    source: "item",
                                  },
                                },
                                styles: {
                                  base: {
                                    base: {
                                      backgroundColor: "transparent",
                                      color: {
                                        $token: "color.muted",
                                      },
                                      padding: {
                                        blockStart: "0",
                                        blockEnd: "0",
                                        inlineStart: "0",
                                        inlineEnd: "0",
                                      },
                                    },
                                  },
                                },
                              },
                            ],
                          },
                        },
                      ],
                    },
                  },
                  {
                    id: "starter-header-contact",
                    type: "core/button",
                    version: 1,
                    props: {
                      label: "Contact us",
                      href: "/contact",
                    },
                  },
                ],
              },
            },
          ],
        },
      },
    ],
  } as unknown as BlockDocument;
}
