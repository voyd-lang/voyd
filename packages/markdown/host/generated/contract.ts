import type { VoydPackageAdapterContract } from "@voyd-lang/package-adapter";

export const contract = {
  "abiVersion": 1,
  "packageName": "@voyd-lang/markdown",
  "interfaces": [
    {
      "interfaceId": "voyd:markdown/frontmatter@1",
      "fingerprint": "5cb010fb56b19547"
    },
    {
      "interfaceId": "voyd:markdown/renderer@2",
      "fingerprint": "87878204c3db4b80"
    }
  ],
  "functions": [
    {
      "kind": "sync",
      "interfaceId": "voyd:markdown/renderer@2",
      "functionName": "to_static",
      "capabilities": [],
      "params": [
        {
          "kind": "string"
        }
      ],
      "result": {
        "kind": "array",
        "element": {
          "kind": "union",
          "variants": [
            {
              "name": "Text",
              "fields": [
                {
                  "name": "value",
                  "schema": {
                    "kind": "string"
                  }
                }
              ]
            },
            {
              "name": "Element",
              "fields": [
                {
                  "name": "tag",
                  "schema": {
                    "kind": "string"
                  }
                },
                {
                  "name": "attrs",
                  "schema": {
                    "kind": "record",
                    "fields": [
                      {
                        "name": "title",
                        "schema": {
                          "kind": "string"
                        },
                        "optional": true
                      },
                      {
                        "name": "href",
                        "schema": {
                          "kind": "string"
                        },
                        "optional": true
                      },
                      {
                        "name": "class",
                        "schema": {
                          "kind": "string"
                        },
                        "optional": true
                      },
                      {
                        "name": "start",
                        "schema": {
                          "kind": "i32"
                        },
                        "optional": true
                      },
                      {
                        "name": "align",
                        "schema": {
                          "kind": "string"
                        },
                        "optional": true
                      },
                      {
                        "name": "checked",
                        "schema": {
                          "kind": "bool"
                        },
                        "optional": true
                      }
                    ]
                  }
                },
                {
                  "name": "child_count",
                  "schema": {
                    "kind": "i32"
                  }
                }
              ]
            }
          ]
        }
      }
    },
    {
      "kind": "sync",
      "interfaceId": "voyd:markdown/frontmatter@1",
      "functionName": "split_frontmatter",
      "capabilities": [],
      "params": [
        {
          "kind": "string"
        }
      ],
      "result": {
        "kind": "union",
        "variants": [
          {
            "name": "Ok",
            "fields": [
              {
                "name": "value",
                "schema": {
                  "kind": "record",
                  "fields": [
                    {
                      "name": "json",
                      "schema": {
                        "kind": "string"
                      }
                    },
                    {
                      "name": "body",
                      "schema": {
                        "kind": "string"
                      }
                    }
                  ]
                }
              }
            ]
          },
          {
            "name": "Err",
            "fields": [
              {
                "name": "error",
                "schema": {
                  "kind": "record",
                  "fields": [
                    {
                      "name": "code",
                      "schema": {
                        "kind": "string"
                      }
                    },
                    {
                      "name": "message",
                      "schema": {
                        "kind": "string"
                      }
                    },
                    {
                      "name": "line",
                      "schema": {
                        "kind": "i32"
                      }
                    },
                    {
                      "name": "column",
                      "schema": {
                        "kind": "i32"
                      }
                    }
                  ]
                }
              }
            ]
          }
        ]
      }
    }
  ]
} as const satisfies VoydPackageAdapterContract;
