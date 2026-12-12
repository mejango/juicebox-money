// CTPublisher (@croptop/core-v6 1.0.1): the calls community items use, and its errors so a revert reads by name.
// ponytail: local until the SDK ships Croptop at its next planned release; then import it from there.
export const ctPublisherAbi = [
  {
    "type": "function",
    "name": "tierIdForEncodedIpfsUriOf",
    "inputs": [
      {
        "name": "hook",
        "type": "address"
      },
      {
        "name": "encodedIpfsUri",
        "type": "bytes32"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "allowanceFor",
    "inputs": [
      {
        "name": "hook",
        "type": "address"
      },
      {
        "name": "category",
        "type": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "minimumPrice",
        "type": "uint256"
      },
      {
        "name": "minimumTotalSupply",
        "type": "uint256"
      },
      {
        "name": "maximumTotalSupply",
        "type": "uint256"
      },
      {
        "name": "maximumSplitPercent",
        "type": "uint256"
      },
      {
        "name": "allowedAddresses",
        "type": "address[]"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "configurePostingCriteriaFor",
    "inputs": [
      {
        "name": "allowedPosts",
        "type": "tuple[]",
        "components": [
          {
            "name": "hook",
            "type": "address"
          },
          {
            "name": "category",
            "type": "uint24"
          },
          {
            "name": "minimumPrice",
            "type": "uint104"
          },
          {
            "name": "minimumTotalSupply",
            "type": "uint32"
          },
          {
            "name": "maximumTotalSupply",
            "type": "uint32"
          },
          {
            "name": "maximumSplitPercent",
            "type": "uint32"
          },
          {
            "name": "allowedAddresses",
            "type": "address[]"
          }
        ]
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "mintFrom",
    "inputs": [
      {
        "name": "hook",
        "type": "address"
      },
      {
        "name": "posts",
        "type": "tuple[]",
        "components": [
          {
            "name": "encodedIpfsUri",
            "type": "bytes32"
          },
          {
            "name": "totalSupply",
            "type": "uint32"
          },
          {
            "name": "price",
            "type": "uint104"
          },
          {
            "name": "category",
            "type": "uint24"
          },
          {
            "name": "splitPercent",
            "type": "uint32"
          },
          {
            "name": "splits",
            "type": "tuple[]",
            "components": [
              {
                "name": "percent",
                "type": "uint32"
              },
              {
                "name": "projectId",
                "type": "uint64"
              },
              {
                "name": "beneficiary",
                "type": "address"
              },
              {
                "name": "preferAddToBalance",
                "type": "bool"
              },
              {
                "name": "lockedUntil",
                "type": "uint48"
              },
              {
                "name": "hook",
                "type": "address"
              }
            ]
          }
        ]
      },
      {
        "name": "token",
        "type": "address"
      },
      {
        "name": "amount",
        "type": "uint256"
      },
      {
        "name": "nftBeneficiary",
        "type": "address"
      },
      {
        "name": "feeBeneficiary",
        "type": "address"
      },
      {
        "name": "additionalPayMetadata",
        "type": "bytes"
      }
    ],
    "outputs": [],
    "stateMutability": "payable"
  },
  {
    "type": "error",
    "name": "CTPublisher_DuplicatePayMetadata",
    "inputs": [
      {
        "name": "payMetadataId",
        "type": "bytes4"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_DuplicatePost",
    "inputs": [
      {
        "name": "encodedIpfsUri",
        "type": "bytes32"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_EmptyEncodedIpfsUri",
    "inputs": [
      {
        "name": "postIndex",
        "type": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_FeePaymentFailed",
    "inputs": [
      {
        "name": "feeAmount",
        "type": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_InsufficientEthSent",
    "inputs": [
      {
        "name": "expected",
        "type": "uint256"
      },
      {
        "name": "sent",
        "type": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_InsufficientPayment",
    "inputs": [
      {
        "name": "expected",
        "type": "uint256"
      },
      {
        "name": "sent",
        "type": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_InvalidFeeBeneficiary",
    "inputs": []
  },
  {
    "type": "error",
    "name": "CTPublisher_InvalidPaymentTokenContext",
    "inputs": [
      {
        "name": "token",
        "type": "address"
      },
      {
        "name": "tokenCurrency",
        "type": "uint256"
      },
      {
        "name": "tokenDecimals",
        "type": "uint256"
      },
      {
        "name": "pricingCurrency",
        "type": "uint256"
      },
      {
        "name": "pricingDecimals",
        "type": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_MaxTotalSupplyLessThanMin",
    "inputs": [
      {
        "name": "min",
        "type": "uint256"
      },
      {
        "name": "max",
        "type": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_MintNotDelivered",
    "inputs": [
      {
        "name": "hook",
        "type": "address"
      },
      {
        "name": "beneficiary",
        "type": "address"
      },
      {
        "name": "expectedBalance",
        "type": "uint256"
      },
      {
        "name": "actualBalance",
        "type": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_MsgValueNotAllowed",
    "inputs": [
      {
        "name": "value",
        "type": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_NativeTokenAmountMismatch",
    "inputs": [
      {
        "name": "amount",
        "type": "uint256"
      },
      {
        "name": "msgValue",
        "type": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_NoPosts",
    "inputs": [
      {
        "name": "caller",
        "type": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_NotInAllowList",
    "inputs": [
      {
        "name": "addr",
        "type": "address"
      },
      {
        "name": "allowedAddresses",
        "type": "address[]"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_OverflowAlert",
    "inputs": [
      {
        "name": "value",
        "type": "uint256"
      },
      {
        "name": "limit",
        "type": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_PermitAllowanceNotEnough",
    "inputs": [
      {
        "name": "amount",
        "type": "uint256"
      },
      {
        "name": "allowance",
        "type": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_PriceFeedUnavailable",
    "inputs": [
      {
        "name": "paymentCurrency",
        "type": "uint256"
      },
      {
        "name": "pricingCurrency",
        "type": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_PriceTooSmall",
    "inputs": [
      {
        "name": "price",
        "type": "uint256"
      },
      {
        "name": "minimumPrice",
        "type": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_ReentrantTokenTransfer",
    "inputs": [
      {
        "name": "token",
        "type": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_SplitPercentExceedsMaximum",
    "inputs": [
      {
        "name": "splitPercent",
        "type": "uint256"
      },
      {
        "name": "maximumSplitPercent",
        "type": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_TemporaryAllowanceNotConsumed",
    "inputs": [
      {
        "name": "token",
        "type": "address"
      },
      {
        "name": "spender",
        "type": "address"
      },
      {
        "name": "allowance",
        "type": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_TotalSupplyTooBig",
    "inputs": [
      {
        "name": "totalSupply",
        "type": "uint256"
      },
      {
        "name": "maximumTotalSupply",
        "type": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_TotalSupplyTooSmall",
    "inputs": [
      {
        "name": "totalSupply",
        "type": "uint256"
      },
      {
        "name": "minimumTotalSupply",
        "type": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_UnauthorizedToPostInCategory",
    "inputs": [
      {
        "name": "hook",
        "type": "address"
      },
      {
        "name": "category",
        "type": "uint24"
      }
    ]
  },
  {
    "type": "error",
    "name": "CTPublisher_ZeroTotalSupply",
    "inputs": [
      {
        "name": "hook",
        "type": "address"
      },
      {
        "name": "category",
        "type": "uint24"
      }
    ]
  }
] as const
