{
  "targets": [
    {
      "target_name": "win32_snap_layout",
      "sources": [
        "snap_layout.cc"
      ],
      "defines": [
        "NAPI_VERSION=8",
        "UNICODE",
        "_UNICODE",
        "WIN32_LEAN_AND_MEAN",
        "NOMINMAX"
      ],
      "conditions": [
        [
          "OS==\"win\"",
          {
            "libraries": [
              "-luser32.lib",
              "-lcomctl32.lib"
            ],
            "msvs_settings": {
              "VCCLCompilerTool": {
                "ExceptionHandling": 1,
                "WarningLevel": 4
              }
            }
          }
        ]
      ]
    },
    {
      "target_name": "win32_process",
      "sources": [
        "process_handles.cc",
        "private_memory.cc"
      ],
      "defines": [
        "NAPI_VERSION=8",
        "UNICODE",
        "_UNICODE",
        "WIN32_LEAN_AND_MEAN",
        "NOMINMAX"
      ],
      "conditions": [
        [
          "OS==\"win\"",
          {
            "libraries": [
              "-lpsapi.lib"
            ],
            "msvs_settings": {
              "VCCLCompilerTool": {
                "ExceptionHandling": 1,
                "WarningLevel": 4
              }
            }
          }
        ]
      ]
    }
  ]
}
