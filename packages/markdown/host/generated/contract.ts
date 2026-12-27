import type { VoydPackageAdapterContract } from "@voyd-lang/package-adapter";

export const contract = {
  "abiVersion": 1,
  "packageName": "@voyd-lang/markdown",
  "interfaces": [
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
    }
  ]
} as const satisfies VoydPackageAdapterContract;
